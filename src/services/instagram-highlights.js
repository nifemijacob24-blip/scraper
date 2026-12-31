const { createResultCache } = require('./result-cache');
const { createHighlightsParser, validHighlights } = require('../scrapers/instagram-highlights');
const { queues, backupSettings, getBasicProfile } = require('./instagram-basic-profile');
const { createTimelineReader } = require('./instagram-full-profile');
const { resultCost } = require('./instagram-profile-credits');
const { notifyProfileFailure } = require('../utils/notifier');

async function scrapeCreators(handle, userId, age) {
    const key = process.env.SCRAPE_CREATORS_API_KEY;
    if (!key) throw Object.assign(Error('Highlights fallback unavailable'), { statusCode: 502 });
    const url = new URL('https://api.scrapecreators.com/v1/instagram/user/highlights');
    if (userId) url.searchParams.set('user_id', userId);
    else url.searchParams.set('handle', handle);
    if (age) url.searchParams.set('cache_max_age', age);
    const response = await fetch(url, {
        headers: { 'x-api-key': key, Accept: 'application/json' },
        signal: AbortSignal.timeout(9600), redirect: 'error'
    }).catch(error => {
        throw Object.assign(Error('Highlights provider unavailable'), { statusCode: error.name === 'TimeoutError' ? 504 : 502 });
    });
    if (response.status === 404) throw Object.assign(Error('Instagram profile not found.'), { statusCode: 404 });
    const payload = await response.json().catch(() => null);
    if ((response.ok || response.status === 500) && (payload?.success === false || payload?.error) &&
        /^(?:(?:instagram )?(?:user|account|profile) (?:not found|does not exist)|profile is unavailable on instagram)[.!]?$/i.test(payload.message)) {
        throw Object.assign(Error('Instagram profile not found.'), { statusCode: 404 });
    }
    if (!response.ok || payload?.success !== true || payload.error) {
        const statusCode = [429, 504].includes(response.status) ? response.status : 502;
        throw Object.assign(Error('Highlights lookup failed'), { statusCode });
    }
    return { highlights: payload.highlights ?? payload.data?.highlights,
        cached: payload.cached, credits_charged: payload.credits_charged };
}

function createHighlightsLookup({ fallback = scrapeCreators, notify = notifyProfileFailure,
    profiles = getBasicProfile, runLookup = queues.runLookup, ...options } = {}) {
    const cache = createResultCache(128, 256 * 1024);
    const pending = new Map();
    const read = createTimelineReader({
        ...options, browser: null, parserFactory: createHighlightsParser, detectMissing: true,
        notify: event => notify({ ...event, highlights: true, errorMsg: 'Public highlights lookup failed. Trying fallback.' })
    });

    async function load(handle, userId, age, key, onCharge) {
        const hint = handle || profiles.handleForId(userId)?.toLowerCase();
        let result;
        if (hint) {
            try { result = await read(hint, userId); }
            catch (error) {
                if (error.statusCode !== 404 || !userId) throw error;
                // A numeric ID can outlive a renamed account.
            }
        }
        if (!result) result = await fallback(handle, userId, age);
        const { highlights } = result;
        if (!validHighlights(highlights, handle, userId)) throw Object.assign(Error('Invalid highlights'), { statusCode: 502 });
        const credits_charged = resultCost(result);
        if (credits_charged) await onCharge?.(credits_charged);
        const owner = result.user ?? highlights[0]?.owner;
        if (owner) profiles.rememberProfile(owner);
        const data = { highlights, highlights_count: highlights.length };
        if (age && credits_charged) {
            cache.set(key, { data, time: Date.now() });
        }
        return { ...data, credits_charged };
    }

    return async function lookup(handle, userId, age, onCharge) {
        const key = JSON.stringify([handle, userId]);
        const hit = age && cache.get(key);
        if (hit && Date.now() - hit.time <= parseInt(age, 10) * 86400000) {
            return { ...hit.data, credits_charged: 0 };
        }
        const requestKey = key + '/' + age;
        if (pending.has(requestKey)) return { ...await pending.get(requestKey), credits_charged: 0 };
        const request = runLookup(() => load(handle, userId, age, key, onCharge));
        pending.set(requestKey, request);
        try { return await request; }
        finally { pending.delete(requestKey); }
    };
}

module.exports = { createHighlightsLookup, getHighlights: createHighlightsLookup(backupSettings(process.env)) };
