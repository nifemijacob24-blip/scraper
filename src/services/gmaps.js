const axios = require('axios');
const { Agent } = require('node:https');
const { createSearch } = require('./getanyapi-search');
const { proxyLookup } = require('./tiktok-proxies');
const { readSearch } = require('../scrapers/gmaps-public');
const { normalize } = require('../scrapers/gmaps');

const endpoints = { reviews: '/v1/gmaps/reviews', search: '/v1/gmaps/search' };
const actors = { reviews: 'compass~google-maps-reviews-scraper', search: 'compass~crawler-google-places' };
const sortNames = { newest: 'newest', relevant: 'mostRelevant', highest: 'highestRanking', lowest: 'lowestRanking' };
const httpsAgent = new Agent({ rejectUnauthorized: true, keepAlive: true, maxFreeSockets: 2 });

async function fetchActor(kind, target, key) {
    const input = kind === 'search' ? {
        searchStringsArray: [target.query], locationQuery: target.location || undefined,
        maxCrawledPlacesPerSearch: target.limit, language: 'en', maximumLeadsEnrichmentRecords: 0, maxImages: 0
    } : {
        startUrls: [{ url: target.url }], maxReviews: target.limit, reviewsSort: sortNames[target.sort], language: 'en'
    };
    try {
        const { data } = await axios.post('https://api.apify.com/v2/actors/' + actors[kind] + '/run-sync-get-dataset-items',
            input, { params: { timeout: 9, format: 'json', maxItems: target.limit },
                headers: { Authorization: 'Bearer ' + key, Accept: 'application/json' },
                httpsAgent, proxy: false, maxRedirects: 0, maxContentLength: 6 * 1024 * 1024,
                signal: AbortSignal.timeout(9800) });
        return data;
    } catch (error) {
        const status = error.response?.status;
        if (status === 408 || error.response?.data?.error?.type === 'run-timeout-exceeded') {
            throw Object.assign(Error('Timeout'), { statusCode: 504 });
        }
        if ([400, 404, 422].includes(status)) throw Error('Maps actor unavailable');
        throw error;
    }
}

function createMapsLookup(kind, { env = process.env, now = Date.now, read = readSearch,
    fetchPage = fetchActor, ...options } = {}) {
    const search = kind === 'search';
    // Decodo returned consent redirects. Public place previews did not supply
    // a verified review list. Only schedule the successful search path.
    const publicLookup = search ? proxyLookup({
        env: { RAYOBYTE_PROXY_URL: env.RAYOBYTE_PROXY_URL }, now, read, normalize
    }) : undefined;
    return createSearch({
        endpoint: endpoints[kind], publicLookup, platform: 'Google Maps', label: 'Google Maps ' + kind,
        provider: 'Apify', keySetting: 'APIFY_API_TOKEN',
        parameters: ({ query, location, url, limit, sort }) => search ? { query, location, limit } : { url, limit, sort },
        async request(target, key) {
            const start = performance.now();
            const result = normalize(await fetchPage(kind, target, key), target);
            if (performance.now() - start > 10000) throw Object.assign(Error('Timeout'), { statusCode: 504 });
            return result;
        },
        normalize: result => result
    }, { env, now, ...options });
}

module.exports = { endpoints, sortNames, createMapsLookup };
