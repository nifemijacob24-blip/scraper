const { createResultCache } = require('./result-cache');
const { queues, profileProxy, backupSettings, createProxyRoutes, publicLookup, getBasicProfile } = require('./instagram-basic-profile');
const { browserLookup, checkProfilePage } = require('../scrapers/instagram-basic-browser');
const { createProfileParser } = require('../scrapers/instagram-full-profile');
const { ProfileBusyError } = require('./instagram-capacity');
const { notifyProfileFailure } = require('../utils/notifier');
const { resultCost } = require('./instagram-profile-credits');

async function scrapeCreators(handle, trim, age) {
    const key = process.env.SCRAPE_CREATORS_API_KEY;
    if (!key) throw new Error('Profile fallback unavailable');
    const url = new URL('https://api.scrapecreators.com/v1/instagram/profile');
    url.searchParams.set('handle', handle);
    if (age) url.searchParams.set('cache_max_age', age);
    if (trim) url.searchParams.set('trim', 'true');
    const response = await fetch(url, {
        headers: { 'x-api-key': key, Accept: 'application/json' },
        signal: AbortSignal.timeout(9600), redirect: 'error'
    });
    if (!response.ok) {
        const error = new Error('Profile provider unavailable');
        error.statusCode = [404, 429, 504].includes(response.status) ? response.status : 502;
        throw error;
    }
    const payload = await response.json();
    if (payload.success === false || payload.error) throw Object.assign(Error('Profile lookup failed'), { statusCode: 502 });
    return { user: payload.data?.user ?? payload.user, cursor: payload.cursor ?? null,
        credits_charged: payload.credits_charged, cached: payload.cached };
}

function matchesHandle(user, handle) {
    return typeof user?.username === 'string' && user.username.toLowerCase() === handle &&
        /^[1-9]\d{0,19}$/.test(String(user.pk ?? user.id));
}

// Share the HTTP/browser path and B1 queues. Each endpoint owns its cooldowns.
function createTimelineReader({ readPage = publicLookup, browser = browserLookup,
    primary = profileProxy, backup, backupName, notify = notifyProfileFailure,
    parserFactory = createProfileParser, detectMissing = false } = {}) {
    const routes = createProxyRoutes(primary, backup, backupName, 'Rayobyte');
    return async function readTimeline(handle, trim) {
        let result;
        for (const route of routes) {
            if (Date.now() < route.resumeAt) continue;
            // Never combine a partial document from one attempt with a different attempt.
            const parser = parserFactory(handle, trim);
            if (detectMissing) {
                const parse = parser.fromHtml;
                parser.fromHtml = (html, ...args) => {
                    checkProfilePage(html);
                    return parse(html, ...args);
                };
            }
            try {
                const start = performance.now();
                result = await readPage(null, handle, route.proxy, parser.fromHtml);
                if (!result && browser) result = await queues.runBrowser(() => {
                    if (!detectMissing) return browser(null, handle, route.proxy, parser);
                    const budget = Math.floor(9400 - (performance.now() - start));
                    if (budget > 0) return browser(null, handle, route.proxy, parser, budget);
                });
                if (!matchesHandle(result?.user, handle)) throw Error('Incomplete profile');
                route.failures = 0;
                break;
            } catch (error) {
                if (error instanceof ProfileBusyError) throw error;
                if (detectMissing && error.statusCode === 404) throw error;
                result = null;
                notify({ stage: route.name, handle, statusCode: error.response?.status ??
                    (error.code === 'ERR_CANCELED' ? 'Timeout' : 'Extraction failed'),
                    errorMsg: 'Public timeline lookup failed. Trying fallback.' });
                if (++route.failures >= 3) {
                    route.resumeAt = Date.now() + 300000;
                    route.failures = 0;
                }
            }
        }
        return result;
    };
}

function createProfileLookup({ fallback = scrapeCreators, remember = getBasicProfile.rememberProfile,
    ...options } = {}) {
    const cache = createResultCache(128, 1024 * 1024);
    const pending = new Map();
    const readTimeline = createTimelineReader({ ...options, detectMissing: true });

    async function load(handle, trim, age, key, onCharge) {
        let result = await readTimeline(handle, trim);
        if (!result) result = await fallback(handle, trim, age);
        const { user, cursor, cached } = result;
        const credits_charged = resultCost(result);
        if (!matchesHandle(user, handle)) {
            throw new Error('Invalid Instagram profile');
        }
        if (credits_charged) await onCharge?.(credits_charged);
        remember(user);
        const data = { user, cursor: cursor ?? null };
        if (age && credits_charged && !cached) {
            cache.set(key, { data, time: Date.now() });
        }
        return { ...data, credits_charged };
    }

    return async function lookup(handle, trim, age, onCharge) {
        const key = handle + '/' + trim;
        const hit = age && cache.get(key);
        if (hit && Date.now() - hit.time <= parseInt(age, 10) * 86400000) {
            return { ...hit.data, credits_charged: 0 };
        }
        const requestKey = key + '/' + age;
        if (pending.has(requestKey)) return { ...await pending.get(requestKey), credits_charged: 0 };
        const request = queues.runLookup(() => load(handle, trim, age, key, onCharge));
        pending.set(requestKey, request);
        try { return await request; }
        finally { pending.delete(requestKey); }
    };
}

module.exports = { createTimelineReader, getProfile: createProfileLookup(backupSettings(process.env)), createProfileLookup };
