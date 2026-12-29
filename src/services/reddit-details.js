const axios = require('axios');
const any = require('./getanyapi');
const { queues, backupSettings, createProxyRoutes } = require('./instagram-basic-profile');
const { resultCost } = require('./instagram-profile-credits');
const { ProfileBusyError } = require('./instagram-capacity');
const { createResultCache } = require('./result-cache');
const { notifyFailure } = require('../utils/notifier');
const { readPublicPage, readDirectory, directoryIdentity, snapshot, normalizeManaged } = require('../scrapers/reddit-details');
const { readDaily, dailyProfile } = require('../scrapers/reddit-details-daily');
const { readBrowserDetails } = require('../scrapers/reddit-details-browser');

const endpoint = '/v1/reddit/subreddit/details';
const maxAge = age => parseInt(age, 10) * 86400000;

function alertMessage(stage, status) {
    if (stage === 'Queue') return 'Reddit lookup capacity reached. No paid fallback was attempted.';
    if (stage === 'Endpoint') {
        if (status === 404) return 'The requested community was unavailable.';
        return 'Subreddit details lookup failed. No result was delivered.';
    }
    if (stage === 'ScrapeCreators' && [401, 402, 403].includes(status)) {
        return 'Managed lookup rejected. Check provider access and available credits.';
    }
    if (status === 429) return 'Subreddit details provider rate limit reached.';
    if (status === 504) return 'Subreddit details provider timed out.';
    return 'Subreddit details provider failed to return a validated result.';
}

async function managedDetails(name, age, key) {
    const params = { subreddit: name };
    if (age) params.cache_max_age = age;
    const { data } = await axios.get('https://api.scrapecreators.com' + endpoint, {
        params, headers: { 'x-api-key': key, Accept: 'application/json' },
        maxRedirects: 0, maxContentLength: 512 * 1024, signal: AbortSignal.timeout(9800)
    });
    return data;
}

async function anyDetails(name, key) {
    const call = any.session(key);
    const d = await call.run('reddit.subreddit_details', { subreddit: name });
    const display = d.name?.replace(/^\/?r\//i, '');
    any.check(display?.toLowerCase() === name.toLowerCase() && typeof d.id === 'string' &&
        /^(?:t5_)?[a-z0-9]+$/i.test(d.id) && Number.isFinite(d.createdUtc) &&
        d.createdUtc > 0 && d.createdUtc * 1000 <= Date.now() &&
        (d.weeklyActiveUsers == null || (Number.isSafeInteger(d.weeklyActiveUsers) && d.weeklyActiveUsers >= 0)));
    const result = call.finish({ data: {
        subreddit_id: d.id.startsWith('t5_') ? d.id : 't5_' + d.id,
        display_name: display, subscribers: null, weekly_active_users: d.weeklyActiveUsers ?? null,
        weekly_contributions: null, description: d.description, rules: null, icon_img: d.iconUrl,
        header_img: null, advertiser_category: d.advertiserCategory, created_at: new Date(d.createdUtc * 1000).toISOString(),
        submit_text: null
    } });
    return { data: result.data, cost: result.cached ? 0 : 1, cachedAt: null };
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

function createLookup({ env = process.env, read = readPublicPage, fallback = managedDetails, run = queues.runLookup,
    browser = readBrowserDetails, directory = readDirectory, daily = readDaily, runBrowser = queues.runBrowser,
    notify = notifyFailure, now = Date.now } = {}) {
    const { backup, backupName } = backupSettings(env);
    const providers = createProxyRoutes(env.PROXY_URL?.trim(), backup, backupName)
        .filter(p => p.proxy);
    for (const p of providers) {
        p.directory = { failures: 0, resumeAt: 0 };
        p.daily = { failures: 0, resumeAt: 0 };
    }
    const apiKey = any.apiKey(env) || env.SCRAPE_CREATORS_API_KEY?.trim();
    if (apiKey) providers.push({ name: any.apiKey(env) ? 'GetAnyAPI' : 'ScrapeCreators', failures: 0, resumeAt: 0 });
    const cache = createResultCache(128, 128 * 1024);
    const pending = new Map();
    const alerts = new Map();

    function alert(stage, statusCode, method) {
        if (alerts.get(stage) > now()) return;
        alerts.set(stage, now() + 60000);
        const status = Number.isInteger(statusCode) && statusCode >= 400 && statusCode <= 599 ? statusCode : 502;
        Promise.resolve().then(() => notify({ endpoint, stage, statusCode: status,
            params: { method, platform: 'Reddit' }, errorMsg: alertMessage(stage, status) })).catch(() => {});
    }

    function failed(stage) {
        if (++stage.failures >= 3) {
            stage.resumeAt = now() + 300000;
            stage.failures = 0;
        }
    }

    async function live(name, proxy) {
        const page = await read(name, proxy);
        const data = page === null ? await runBrowser(() => browser(name, proxy)) : page;
        return { data, cost: 1, cachedAt: null };
    }

    async function dated(name, age, p, method) {
        let stage = 'Directory';
        try {
            const raw = await directory(name, p.proxy);
            const record = snapshot(name, raw, now(), maxAge(age));
            p.directory.failures = p.directory.resumeAt = 0;
            if (record) return record;
            const identity = directoryIdentity(name, raw, now());
            if (!identity) return null;
            if (now() < p.daily.resumeAt) return;
            stage = 'Daily';
            const html = await daily(identity, p.proxy);
            const result = html && dailyProfile(identity, html, now(), maxAge(age));
            p.daily.failures = p.daily.resumeAt = 0;
            return result || null;
        } catch (error) {
            if (error instanceof ProfileBusyError) throw error;
            const timeout = ['ERR_CANCELED', 'ETIMEDOUT', 'ECONNABORTED'].includes(error.code);
            alert(p.name + ' ' + stage, error.response?.status ?? (timeout ? 504 : 502), method);
            failed(stage === 'Daily' ? p.daily : p.directory);
        }
    }

    async function extract(name, age, method) {
        let statusCode = 502;
        let checkDirectory = Boolean(age);
        for (const p of providers) {
            // Only opt-in requests can check a dated record before a live lookup.
            if (checkDirectory && p.proxy && now() >= p.directory.resumeAt) {
                const record = await dated(name, age, p, method);
                // A verified miss won't change on the other proxy. A failed
                // request or cooldown still allows an independent retry.
                if (record === null) checkDirectory = false;
                if (record) return { data: record.data, cost: 0, cachedAt: new Date(record.time).toISOString() };
            }
            if (now() < p.resumeAt) continue;
            try {
                const result = p.proxy
                    ? await live(name, p.proxy)
                    : p.name === 'GetAnyAPI' ? await anyDetails(name, apiKey)
                    : managedResult(name, await fallback(name, age, apiKey), age, now());
                p.failures = p.resumeAt = 0;
                return result;
            } catch (error) {
                if (error instanceof ProfileBusyError) throw error;
                const status = error.response?.status ?? error.statusCode;
                if (status === 404 || ['private', 'banned'].includes(error.response?.data?.reason)) {
                    p.failures = 0;
                    throw Object.assign(Error(), { statusCode: 404 });
                }
                const timeout = error.name === 'TimeoutError' ||
                    ['ERR_CANCELED', 'ETIMEDOUT', 'ECONNABORTED'].includes(error.code);
                statusCode = timeout ? 504 : [429, 504].includes(status) ? status : 502;
                alert(p.name, status ?? statusCode, method);
                failed(p);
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
