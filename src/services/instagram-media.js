const { parseEmbed } = require('../scrapers/instagram-post');
const { queues, publicHtml, profileProxy, createProxyRoutes } = require('./instagram-basic-profile');
const { ProfileBusyError } = require('./instagram-capacity');
const { resultCost } = require('./instagram-profile-credits');
const { notifyProfileFailure } = require('../utils/notifier');

// Each endpoint has independent proxy health, request sharing and cache state.
function createPostReader({ primary = profileProxy, backup, backupName, read = publicHtml,
    path, parse, notify = notifyProfileFailure, prepare = async data => data }) {
    const routes = createProxyRoutes(primary, backup, backupName);
    return async function readPost({ shortcode, trim }) {
        for (const route of routes) {
            if (route.resumeAt > Date.now()) continue;
            try {
                const html = await read(path(shortcode), route.proxy);
                const data = parse(html, shortcode, trim);
                if (!data) throw Error('Incomplete post response');
                const prepared = await prepare(data, route.proxy);
                route.failures = 0;
                return prepared;
            } catch (error) {
                if (error instanceof ProfileBusyError) throw error;
                notify({ stage: route.name, shortcode, statusCode: error.response?.status ?? 'Extraction failed',
                    errorMsg: 'Public post lookup failed. Trying fallback.' });
                if (++route.failures >= 3) {
                    route.failures = 0;
                    route.resumeAt = Date.now() + 300000;
                }
            }
        }
    };
}

function createEmbedReader(options) {
    return createPostReader({ ...options, path: code => 'p/' + code + '/embed/', parse: parseEmbed });
}

function createMediaLookup(extract, runLookup, freshCost) {
    return createResultLookup(extract, {
        runLookup, freshCost,
        cacheKey: ({ shortcode, trim, region, download_media }) =>
            JSON.stringify([shortcode, trim, region, download_media])
    });
}

function createResultLookup(extract, { cacheKey, cache = new Map(), runLookup = queues.runLookup, freshCost = () => 1 }) {
    const pending = new Map();
    async function load(params, key, onCharge, price) {
        const result = await extract(params);
        const data = result?.data;
        const credits_charged = resultCost(result) ? price : 0;
        if (credits_charged) await onCharge(credits_charged);
        if (params.cache_max_age && credits_charged && Buffer.byteLength(JSON.stringify(data)) <= 512 * 1024) {
            cache.delete(key);
            if (cache.size >= 64) cache.delete(cache.keys().next().value);
            cache.set(key, { data, time: Date.now() });
        }
        return { data, credits_charged };
    }

    return async function lookup(params, onCharge, availableCredits) {
        const age = params.cache_max_age;
        const key = cacheKey(params);
        const hit = age && cache.get(key);
        if (hit && Date.now() - hit.time <= parseInt(age, 10) * 86400000) {
            return { data: hit.data, credits_charged: 0 };
        }
        const requestKey = key + '/' + age;
        if (pending.has(requestKey)) return { ...await pending.get(requestKey), credits_charged: 0 };
        // Only a new upstream request needs a balance covering the full price.
        const price = freshCost(params);
        if (availableCredits < price) {
            throw Object.assign(Error('Insufficient credits.'), { statusCode: 403 });
        }
        const request = runLookup(() => load(params, key, onCharge, price));
        pending.set(requestKey, request);
        try { return await request; }
        finally { pending.delete(requestKey); }
    };
}

module.exports = { createPostReader, createEmbedReader, createMediaLookup, createResultLookup };
