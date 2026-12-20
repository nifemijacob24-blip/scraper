const axios = require('axios');
const { queues, backupSettings, createProxyRoutes } = require('./instagram-basic-profile');
const { resultCost } = require('./instagram-profile-credits');
const { ProfileBusyError } = require('./instagram-capacity');
const { createResultCache } = require('./result-cache');
const { notifyFailure } = require('../utils/notifier');
const { readDetails, readDirectory, snapshot, normalizeManaged } = require('../scrapers/reddit-details');
const { readBrowserDetails } = require('../scrapers/reddit-details-browser');

const endpoint = '/v1/reddit/subreddit/details';
const maxAge = age => parseInt(age, 10) * 86400000;

async function managedDetails(name, age, key) {
    const params = { subreddit: name };
    if (age) params.cache_max_age = age;
    const { data } = await axios.get('https://api.scrapecreators.com' + endpoint, {
        params, headers: { 'x-api-key': key, Accept: 'application/json' },
        maxRedirects: 0, maxContentLength: 512 * 1024, signal: AbortSignal.timeout(20000)
    });
    return data;
}

function managedResult(name, raw, age, now) {
    const data = normalizeManaged(name, raw);
    const cost = raw.cached_at != null ? 0 : resultCost(raw);
    if (cost) return { data, cost, cachedAt: null };
    const time = typeof raw.cached_at === 'string' ? Date.parse(raw.cached_at) : NaN;
    if (!age || !Number.isFinite(time) || time > now || now - time > maxAge(age)) {
        throw Error('Invalid cache age');
    }
    return { data, cost, cachedAt: new Date(time).toISOString() };
}

function createLookup({ env = process.env, read = readDetails, fallback = managedDetails, run = queues.runLookup,
    browser = readBrowserDetails, directory = readDirectory, runBrowser = queues.runBrowser,
    notify = notifyFailure, now = Date.now } = {}) {
    const { backup, backupName } = backupSettings(env);
    // Keep separate health counters so persistent HTML blocks don't disable
    // a working browser path on the same proxy.
    const providers = createProxyRoutes(env.PROXY_URL?.trim(), backup, backupName)
        .filter(p => p.proxy)
        .flatMap(p => [
            { ...p, name: p.name + ' Directory', directory: true },
            { ...p, read },
            { ...p, name: p.name + ' Browser', read: (name, proxy) => runBrowser(() => browser(name, proxy)) }
        ]);
    const apiKey = env.SCRAPE_CREATORS_API_KEY?.trim();
    if (apiKey) providers.push({ name: 'ScrapeCreators', failures: 0, resumeAt: 0 });
    const cache = createResultCache(128, 128 * 1024);
    const pending = new Map();
    const alerts = new Map();

    function alert(stage, statusCode, method) {
        if (alerts.get(stage) > now()) return;
        alerts.set(stage, now() + 60000);
        Promise.resolve().then(() => notify({ endpoint, stage, statusCode,
            params: { method, platform: 'Reddit' }, errorMsg: 'Subreddit lookup failed' })).catch(() => {});
    }

    async function extract(name, age, method) {
        let statusCode = 502;
        let checkDirectory = Boolean(age);
        for (const p of providers) {
            if (now() < p.resumeAt) continue;
            try {
                if (p.directory) {
                    if (!checkDirectory) continue;
                    const raw = await directory(name, p.proxy);
                    const record = snapshot(name, raw, now(), maxAge(age));
                    // The same directory will not have a newer copy on another proxy.
                    checkDirectory = false;
                    p.failures = p.resumeAt = 0;
                    if (!record) continue;
                    return { data: record.data, cost: 0, cachedAt: new Date(record.time).toISOString() };
                }
                const result = p.proxy
                    ? { data: await p.read(name, p.proxy), cost: 1, cachedAt: null }
                    : managedResult(name, await fallback(name, age, apiKey), age, now());
                p.failures = p.resumeAt = 0;
                return result;
            } catch (error) {
                if (error instanceof ProfileBusyError) throw error;
                const status = error.response?.status ?? error.statusCode;
                if (!p.directory && (status === 404 || ['private', 'banned'].includes(error.response?.data?.reason))) {
                    p.failures = 0;
                    throw Object.assign(Error(), { statusCode: 404 });
                }
                statusCode = error.name === 'TimeoutError' ||
                    ['ERR_CANCELED', 'ETIMEDOUT', 'ECONNABORTED'].includes(error.code) ? 504 :
                    [429, 504].includes(status) ? status : 502;
                alert(p.name, Number.isInteger(status) && status >= 400 && status <= 599 ? status : statusCode, method);
                if (++p.failures >= 3) {
                    p.resumeAt = now() + 300000;
                    p.failures = 0;
                }
            }
        }
        throw Object.assign(Error(), { statusCode });
    }

    return async function lookup(name, age, user, charge, method = 'GET') {
        const key = name.toLowerCase();
        const hit = age && cache.get(key);
        if (hit && now() - hit.time <= maxAge(age)) {
            return { ...hit.data, cached: true, cached_at: new Date(hit.time).toISOString(),
                credits_remaining: user.credits, credits_charged: 0 };
        }
        const id = key + '/' + (age || 'fresh');
        const shared = pending.get(id);
        if (shared) {
            const result = await shared.task;
            return { ...result, credits_charged: 0,
                credits_remaining: shared.owner === user.id ? result.credits_remaining : user.credits };
        }
        try {
            const task = run(async () => {
                const { data, cost, cachedAt } = await extract(name, age, method);
                const time = now();
                const remaining = cost ? await charge(user, cost) : user.credits;
                if (age && cost) cache.set(key, { data, time });
                return { ...data, cached: !cost, cached_at: cachedAt, credits_remaining: remaining, credits_charged: cost };
            });
            pending.set(id, { task, owner: user.id });
            return await task;
        } catch (error) {
            if (error instanceof ProfileBusyError) alert('Queue', 503, method);
            else if (error.statusCode !== 403) alert('Endpoint', error.statusCode || 500, method);
            throw error;
        } finally {
            pending.delete(id);
        }
    };
}

module.exports = { createLookup, endpoint };
