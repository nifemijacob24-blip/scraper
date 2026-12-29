const { getBasicProfile, backupSettings } = require('./instagram-basic-profile');
const { createTimelineReader } = require('./instagram-full-profile');
const { createResultLookup } = require('./instagram-media');
const { createSearchParser, searchData } = require('../scrapers/instagram-search');
const { notifyProfileFailure } = require('../utils/notifier');

async function managedSearch({ query }) {
    const any = require('./getanyapi-instagram');
    if (any.apiKey()) return any.search(query, any.apiKey());
    const key = process.env.SCRAPE_CREATORS_API_KEY;
    if (!key) throw Error('Search unavailable');
    const url = new URL('https://api.scrapecreators.com/v1/instagram/search');
    url.searchParams.set('query', query);
    const response = await fetch(url, {
        headers: { 'x-api-key': key, Accept: 'application/json' },
        signal: AbortSignal.timeout(9800)
    });
    if (!response.ok) {
        const statusCode = [400, 404, 422, 429, 504].includes(response.status) ? response.status : 502;
        throw Object.assign(Error('Search unavailable'), { statusCode });
    }
    return response.json();
}

function createSearchLookup({ fallback = managedSearch, notify = notifyProfileFailure,
    remember = getBasicProfile.rememberProfile, runLookup, ...options } = {}) {
    const read = createTimelineReader({
        ...options, browser: null, parserFactory: createSearchParser,
        notify: ({ stage, statusCode }) => notify({ search: true, stage, statusCode,
            errorMsg: 'Public search lookup failed. Trying fallback.' })
    });
    const lookup = createResultLookup(async params => {
        // Only an explicit profile URL identifies a single account. Preserve ranked
        // search for ordinary terms, including terms that happen to be handles.
        const match = params.handle && await read(params.handle);
        const query = params.handle || params.query;
        const result = match ? { success: true, users: [match.user] } : await fallback({ query });
        const data = searchData(result, query);
        if (params.handle) {
            const exact = data.users.find(row => (row.user ?? row).username.toLowerCase() === params.handle);
            if (!exact) throw Object.assign(Error('Profile unavailable'), { statusCode: 404 });
            return { data: { query: params.query, users: [exact], hashtags: [], places: [], keywords: [], rank_token: null },
                cached: result.cached, credits_charged: result.credits_charged };
        }
        return { data,
            cached: result.cached, credits_charged: result.credits_charged };
    }, { cacheKey: params => JSON.stringify(params.query), runLookup });

    return async (params, onCharge, balance) => {
        const result = await lookup(params, onCharge, balance);
        for (const row of result.data.users) remember(row.user ?? row);
        return result;
    };
}

module.exports = { createSearchLookup, getInstagramSearch: createSearchLookup(backupSettings(process.env)) };
