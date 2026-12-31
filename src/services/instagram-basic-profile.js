const { createResultCache } = require('./result-cache');
const axios = require('axios');
const { resultCost } = require('./instagram-profile-credits');
const { browserLookup, extractDocument, validHandle } = require('../scrapers/instagram-basic-browser');
const { HttpsProxyAgent } = require('https-proxy-agent');
const { createQueue, ProfileBusyError } = require('./instagram-capacity');
const { notifyProfileFailure } = require('../utils/notifier');

// Basic profile reads are independent. Other endpoints may need their existing
// sticky connection, so never modify the application's shared PROXY_URL.
function basicProfileProxy(proxyUrl, port) {
    if (!proxyUrl || !port) return proxyUrl;
    try {
        const url = new URL(proxyUrl);
        if (url.hostname === 'gate.decodo.com' && /^[1-9]\d{0,4}$/.test(port) && Number(port) <= 65535) {
            url.port = port;
            return url.href;
        }
    } catch {
        // Leave invalid settings to the existing provider error handling.
    }
    return proxyUrl;
}

// Only the configured primary and backup proxy URLs are supplied here.
const agents = new Map();
function agentFor(proxyUrl) {
    if (!agents.has(proxyUrl)) {
        agents.set(proxyUrl, new HttpsProxyAgent(proxyUrl, { keepAlive: true, maxFreeSockets: 8 }));
    }
    return agents.get(proxyUrl);
}

async function publicLookup(id, handle, proxyUrl, parse = extractDocument) {
    if (!validHandle(handle)) throw new Error('Invalid profile handle');
    return parse(await publicHtml(handle.toLowerCase() + '/', proxyUrl), id, handle);
}

async function publicHtml(path, proxyUrl, signal = AbortSignal.timeout(8000)) {
    const response = await axios.get('https://www.instagram.com/' + path, {
        httpsAgent: agentFor(proxyUrl),
        proxy: false,
        headers: { Accept: 'text/html', 'Accept-Language': 'en-US' },
        responseType: 'text',
        maxRedirects: 0,
        maxContentLength: 4 * 1024 * 1024,
        signal
    });
    if (!response.headers['content-type']?.includes('text/html') ||
        /<title[^>]*>\s*(?:login|log in|challenge|checkpoint)\b/i.test(response.data)) {
        throw new Error('Public profile unavailable');
    }
    return response.data;
}

async function directLookup(id, proxyUrl) {
    const { data } = await axios.get('https://i.instagram.com/api/v1/users/' + id + '/info/', {
        httpsAgent: agentFor(proxyUrl),
        proxy: false,
        headers: { Accept: 'application/json' },
        maxRedirects: 0,
        maxContentLength: 1024 * 1024,
        signal: AbortSignal.timeout(5000)
    });
    if (data?.status === 'ok') return data.user;
}

async function scrapeCreators(id, age) {
    const key = process.env.SCRAPE_CREATORS_API_KEY;
    if (!key) throw new Error('Missing extraction API Key in environment');
    const url = new URL('https://api.scrapecreators.com/v1/instagram/basic-profile');
    url.searchParams.set('userId', id);
    if (age) url.searchParams.set('cache_max_age', age);
    const response = await fetch(url, {
        headers: { 'x-api-key': key, Accept: 'application/json' },
        signal: AbortSignal.timeout(9600)
    });
    if (response.status === 404) throw Object.assign(Error('Instagram profile not found.'), { statusCode: 404 });
    const payload = await response.json();
    if (!response.ok || payload?.success === false || payload?.error) {
        const error = new Error('Basic profile unavailable');
        error.statusCode = [400, 404, 422, 429].includes(response.status) ? response.status : 502;
        throw error;
    }
    return payload;
}

function matches(profile, id) {
    return profile && String(profile.pk ?? profile.id) === id &&
        typeof profile.username === 'string' && profile.username.trim().length > 0;
}

// Each lookup mode gets separate cooldowns, but the provider order is shared.
function backupSettings(env) {
    const rayobyte = env.RAYOBYTE_PROXY_URL?.trim();
    if (rayobyte) return { backup: rayobyte, backupName: 'Rayobyte' };
    return { backup: env.OXYLABS_PROXY_URL?.trim(), backupName: 'Oxylabs' };
}

function createProxyRoutes(primary, backup, backupName = 'Oxylabs', preferred = 'Decodo') {
    // Keep the provider name with its own gateway and port settings.
    const decodo = { name: 'Decodo', proxy: primary };
    const alternate = { name: backupName, proxy: backup };
    const routes = backup && backupName === preferred ? [alternate, decodo] : [decodo, alternate];
    if (!routes[1].proxy || routes[1].proxy === routes[0].proxy) routes.pop();
    return routes.map(route => ({ ...route, failures: 0, resumeAt: 0 }));
}

const DAY = 86400000;
function createLookup(direct = directLookup, fallback = scrapeCreators, browser = browserLookup,
    { primary = process.env.PROXY_URL, backup, backupName, readPage, concurrency = capacity.concurrency,
        queueLimit = capacity.queueLimit, waitMs = capacity.waitMs, browserConcurrency = capacity.browserConcurrency,
        onFailure, queues } = {}) {
    const runLookup = queues?.runLookup ?? createQueue(concurrency, queueLimit, waitMs);
    const runBrowser = queues?.runBrowser ?? createQueue(browserConcurrency, Math.min(4, concurrency), waitMs);
    const handles = new Map();
    const cache = createResultCache(1000, 128 * 1024);
    const pending = new Map();
    const publicRoutes = createProxyRoutes(primary, backup, backupName, 'Rayobyte');
    const numericRoutes = createProxyRoutes(primary, backup, backupName, 'Rayobyte');

    // Other successful profile/search requests can supply a URL for an ID-only lookup.
    // The parser still verifies the ID against the live profile before using it.
    function rememberProfile(user) {
        const key = user?.pk ?? user?.id;
        if (typeof key === 'number' && !Number.isSafeInteger(key)) return;
        const id = String(key);
        if (!/^[1-9][0-9]{0,19}$/.test(id) || !validHandle(user?.username)) return;
        handles.delete(id);
        if (handles.size >= 10000) handles.delete(handles.keys().next().value);
        handles.set(id, user.username);
    }

    async function byHandle(id, handle, proxy) {
        // Most public pages already include the profile. Reserve Chromium for
        // pages where the browser must wait for a separate JSON response.
        const start = performance.now();
        const profile = await readPage?.(id, handle, proxy);
        if (profile) return profile;
        return runBrowser(() => {
            const budget = Math.floor(9400 - (performance.now() - start));
            if (budget > 0) return browser(id, handle, proxy, undefined, budget);
        });
    }

    async function load(id, age, handle, onCharge) {
        let profile;
        let charge = 1;
        for (const route of handle ? publicRoutes : numericRoutes) {
            if (Date.now() < route.resumeAt) continue;
            let statusCode = 'Incomplete profile';
            try {
                const user = handle
                    ? await byHandle(id, handle, route.proxy)
                    : await direct(id, route.proxy);
                if (matches(user, id) && (!handle || user.username.toLowerCase() === handle.toLowerCase()) &&
                    typeof user.is_private === 'boolean' && typeof user.full_name === 'string' && user.profile_pic_url) {
                    profile = { ...user, pk: id };
                    route.failures = 0;
                    break;
                }
            } catch (error) {
                // Saturation is local. It must never trigger paid fallback or a proxy cooldown.
                if (error instanceof ProfileBusyError) throw error;
                // A handle may be stale. Resolve the authoritative numeric ID directly.
                if (handle && error.statusCode === 404) break;
                // Proxy errors may include credentials. Never expose them to the caller.
                statusCode = error.response?.status ??
                    (['ERR_CANCELED', 'ETIMEDOUT', 'ECONNABORTED'].includes(error.code) ||
                     error.name === 'TimeoutError' ? 'Timeout' : 'Connection or extraction error');
            }
            onFailure?.({
                stage: route.name,
                userId: id, statusCode,
                errorMsg: (handle ? 'Public profile' : 'Numeric ID') + ' lookup failed. Trying fallback.'
            });
            if (++route.failures >= 3) {
                route.resumeAt = Date.now() + 5 * 60000;
                route.failures = 0;
            }
        }
        if (!profile) {
            profile = await fallback(id, age);
            if (!matches(profile, id)) throw new Error('Invalid Instagram profile response');
            charge = resultCost(profile);
        }
        const { success, credits_remaining, credits_charged, error, message, provider, debug, ...data } = profile;
        if (charge) await onCharge?.(charge);
        rememberProfile(data);
        // Provider cache hits have unknown age. Never reset their freshness window.
        if (age && charge === 1 && !data.cached) {
            cache.set(id, { data, time: Date.now() });
        }
        return { ...data, credits_charged: charge };
    }

    async function lookup(id, age, handle, onCharge) {
        const hit = age && cache.get(id);
        if (hit && Date.now() - hit.time <= parseInt(age, 10) * DAY) {
            return { ...hit.data, credits_charged: 0 };
        }
        const key = id + '/' + age;
        if (pending.has(key)) return { ...await pending.get(key), credits_charged: 0 };
        const request = runLookup(() => load(id, age, handle || handles.get(id), onCharge));
        pending.set(key, request);
        try {
            return await request;
        } finally {
            pending.delete(key);
        }
    }
    lookup.handleForId = id => handles.get(id);
    lookup.rememberProfile = rememberProfile;
    return lookup;
}

function setting(name, fallback, maximum) {
    const n = Number(process.env[name]);
    return Number.isInteger(n) && n > 0 && n <= maximum ? n : fallback;
}

const capacity = {
    concurrency: setting('IG_BASIC_CONCURRENCY', 16, 128),
    queueLimit: setting('IG_BASIC_QUEUE_LIMIT', 16, 1000),
    waitMs: setting('IG_BASIC_QUEUE_WAIT_MS', 10000, 60000),
    browserConcurrency: setting('IG_BASIC_BROWSER_CONCURRENCY', 1, 8)
};

const queues = {
    runLookup: createQueue(capacity.concurrency, capacity.queueLimit, capacity.waitMs, 'lookup'),
    runBrowser: createQueue(capacity.browserConcurrency, Math.min(4, capacity.concurrency), capacity.waitMs, 'browser')
};
const profileProxy = basicProfileProxy(process.env.PROXY_URL, process.env.IG_BASIC_DECODO_PORT?.trim());
const getBasicProfile = createLookup(directLookup, scrapeCreators, browserLookup, {
    queues,
    primary: profileProxy,
    ...backupSettings(process.env),
    readPage: publicLookup,
    onFailure: notifyProfileFailure
});
module.exports = { getBasicProfile, createLookup, publicLookup, publicHtml, agentFor, capacity, basicProfileProxy, queues,
    profileProxy, backupSettings, createProxyRoutes };
