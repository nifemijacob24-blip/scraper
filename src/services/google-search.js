const axios = require('axios');
const { queues } = require('./instagram-basic-profile');
const { createResultLookup } = require('./instagram-media');
const { createResultCache } = require('./result-cache');
const { ProfileBusyError } = require('./instagram-capacity');
const { notifyFailure } = require('../utils/notifier');
const { normalizeSearch } = require('../scrapers/google-search');

const endpoint = '/v1/google/search';

async function managedSearch({ query, region, date_posted, page }, key) {
    const { data } = await axios.get('https://api.scrapecreators.com' + endpoint, {
        params: { query, region, date_posted, page },
        headers: { 'x-api-key': key, Accept: 'application/json' },
        maxRedirects: 0, maxContentLength: 1024 * 1024, signal: AbortSignal.timeout(9800)
    });
    return data;
}

function statusOf(error) {
    if (['ERR_CANCELED', 'ECONNABORTED', 'ETIMEDOUT'].includes(error.code) || error.name === 'TimeoutError') return 504;
    const status = error.response?.status ?? error.statusCode;
    return Number.isInteger(status) && status >= 400 && status <= 599 ? status : 502;
}

function createGoogleSearch({ env = process.env, fetchPage = managedSearch, runLookup = queues.runLookup,
    notify = notifyFailure, now = Date.now } = {}) {
    const key = env.SCRAPE_CREATORS_API_KEY?.trim();
    let failures = 0, resumeAt = 0;
    const alerts = new Map();

    function alert(stage, statusCode, method) {
        if (alerts.get(stage) > now()) return;
        alerts.set(stage, now() + 60000);
        const errorMsg = stage === 'Queue' ? 'Google search capacity reached.' :
            stage === 'Endpoint' ? 'Google search did not deliver a result.' :
            'Google search attempt failed validation or retrieval.';
        Promise.resolve().then(() => notify({ endpoint, stage, statusCode, errorMsg,
            params: { method, platform: 'Google' } })).catch(() => {});
    }

    async function extract(target) {
        if (!key || resumeAt > now()) throw Object.assign(Error('Search unavailable'), { statusCode: 502 });
        try {
            const result = normalizeSearch(await fetchPage(target, key), target);
            failures = resumeAt = 0;
            return result;
        } catch (error) {
            if (error instanceof ProfileBusyError) throw error;
            const status = statusOf(error);
            if ([400, 404, 422].includes(status)) {
                throw Object.assign(Error('Search unavailable'), { statusCode: status });
            }
            alert('ScrapeCreators', status, target.method);
            if (++failures >= 3) {
                failures = 0;
                resumeAt = now() + 300000;
            }
            throw Object.assign(Error('Search unavailable'), { statusCode: [429, 504].includes(status) ? status : 502 });
        }
    }

    const lookup = createResultLookup(extract, { runLookup, cache: createResultCache(128, 256 * 1024),
        cacheKey: ({ query, region, date_posted, page }) => JSON.stringify([query, region, date_posted, page]) });
    const legacy = async (target, charge, balance, method = 'GET') => {
        try {
            return await lookup({ ...target, method }, charge, balance);
        } catch (error) {
            if (error instanceof ProfileBusyError) alert('Queue', 503, method);
            else if (![400, 403, 404, 422].includes(error.statusCode)) alert('Endpoint', statusOf(error), method);
            throw error;
        }
    };
    return require('./getanyapi-search').createSearch({
        endpoint, platform: 'Google', label: 'Google search', allowCache: true, normalize: normalizeSearch,
        parameters: ({ query, region, date_posted, page }) => ({ query, region, date_posted, page })
    }, { env, now, notify, runLookup }, legacy);
}

module.exports = { endpoint, createGoogleSearch, getGoogleSearch: createGoogleSearch() };
