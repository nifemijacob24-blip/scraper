const axios = require('axios');
const { queues } = require('./instagram-basic-profile');
const { createResultLookup } = require('./instagram-media');
const { createResultCache } = require('./result-cache');
const { ProfileBusyError } = require('./instagram-capacity');
const { notifyFailure } = require('../utils/notifier');
function statusOf(error) {
    if (['ERR_CANCELED', 'ECONNABORTED', 'ETIMEDOUT'].includes(error.code) || error.name === 'TimeoutError') return 504;
    const status = error.response?.status ?? error.statusCode;
    return Number.isInteger(status) && status >= 400 && status <= 599 ? status : 502;
}

function createSearch({ endpoint, normalize, parameters, publicLookup, timeoutMs = 25000, label = 'TikTok search', allowCache = false,
    providerPath = endpoint, freshCost, formatHit, forwardCacheAge = false, platform = 'TikTok',
    provider = 'ScrapeCreators', keySetting = 'SCRAPE_CREATORS_API_KEY', request, proxyWarning,
    managedOnBrowserBusy = false },
    { env = process.env, fetchPage, runLookup = queues.runLookup,
    notify = notifyFailure, now = Date.now } = {}) {
    async function managedSearch(target, key) {
        const params = parameters(target);
        if (forwardCacheAge && target.cache_max_age) params.cache_max_age = target.cache_max_age;
        const { data } = await axios.get('https://api.scrapecreators.com' + providerPath, {
            params, headers: { 'x-api-key': key, Accept: 'application/json' },
            maxRedirects: 0, maxContentLength: 6 * 1024 * 1024, signal: AbortSignal.timeout(timeoutMs)
        });
        return data;
    }
    const key = env[keySetting]?.trim();
    let failures = 0, resumeAt = 0;
    const alerts = new Map();

    function alert(stage, statusCode, method, busy, warning) {
        if (alerts.get(stage) > now()) return;
        alerts.set(stage, now() + 60000);
        const queue = ['browser', 'lookup'].includes(busy?.queue) ? busy.queue : null;
        const errorMsg = queue ? label + ' ' + queue + (busy.timedOut ? ' queue wait timed out.' : ' queue is full.') :
            stage === 'Queue' ? label + ' capacity reached.' :
            stage === 'Endpoint' ? label + ' did not deliver a result.' :
            label + ' attempt failed validation or retrieval.';
        Promise.resolve().then(() => notify({ endpoint, stage, statusCode, errorMsg,
            ...(warning && { warning: true, errorMsg: warning }),
            params: { method, platform } })).catch(() => {});
    }

    async function extract(target) {
        if (publicLookup) {
            try {
                const result = await publicLookup(target, (stage, error, elapsed) => {
                    const status = statusOf(error);
                    alert(stage, status, target.method, undefined, proxyWarning?.(error, status, elapsed));
                });
                if (result) return result;
            } catch (error) {
                // Keep overflow in the original lookup slot, with one debit and one cache entry.
                if (!managedOnBrowserBusy || !(error instanceof ProfileBusyError) ||
                    error.queue !== 'browser' || !key || resumeAt > now()) throw error;
            }
        }
        if (!key || resumeAt > now()) throw Object.assign(Error('Search unavailable'), { statusCode: 502 });
        try {
            const result = normalize(await (fetchPage ?? request ?? managedSearch)(target, key), target);
            failures = resumeAt = 0;
            return result;
        } catch (error) {
            if (error instanceof ProfileBusyError) throw error;
            const status = statusOf(error);
            if ([400, 404, 422].includes(status)) {
                throw Object.assign(Error('Search unavailable'), { statusCode: status });
            }
            alert(provider, status, target.method);
            if (++failures >= 3) {
                failures = 0;
                resumeAt = now() + 300000;
            }
            throw Object.assign(Error('Search unavailable'), { statusCode: [429, 504].includes(status) ? status : 502 });
        }
    }

    const lookup = createResultLookup(extract, { runLookup, freshCost, formatHit, cache: allowCache ? createResultCache(128, 256 * 1024) : null,
        cacheKey: target => JSON.stringify(parameters(target)) });
    return async (target, charge, balance, method = 'GET') => {
        try {
            return await lookup({ ...target, method, cache_max_age: allowCache && !target.cursor ? target.cache_max_age : undefined }, charge, balance);
        } catch (error) {
            if (error instanceof ProfileBusyError) alert('Queue', 503, method, error);
            else if (![400, 403, 404, 422].includes(error.statusCode)) alert('Endpoint', statusOf(error), method);
            throw error;
        }
    };
}

module.exports = { createSearch };
