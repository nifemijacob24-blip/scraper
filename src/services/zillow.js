const axios = require('axios');
const { Agent } = require('node:https');
const { createSearch } = require('./tiktok-search');
const { normalize } = require('../scrapers/zillow');

const endpoints = { search: '/v1/zillow/search', item: '/v1/zillow/item' };
const operations = { search: 'zillow.search', item: 'zillow.property' };
const httpsAgent = new Agent({ rejectUnauthorized: true, keepAlive: true, maxFreeSockets: 2 });

async function fetchResults(kind, payload, key) {
    try {
        const { data } = await axios.post('https://api.getanyapi.com/v1/run/' + operations[kind], payload, {
            headers: { Authorization: 'Bearer ' + key, Accept: 'application/json' },
            httpsAgent, proxy: false, maxRedirects: 0, maxContentLength: 4 * 1024 * 1024,
            signal: AbortSignal.timeout(9800)
        });
        return data;
    } catch (error) {
        // Missing listings use output.found. An HTTP 404 here means an unknown operation.
        if (error.response?.status === 404) throw Error('Unknown operation');
        throw error;
    }
}

function createZillowLookup(kind, { fetchPage = fetchResults, ...options } = {}) {
    const parameters = target => kind === 'item' ? { url: target.url } : { location: target.location, limit: 25 };
    return createSearch({
        endpoint: endpoints[kind], parameters, platform: 'Zillow', label: 'Zillow ' + kind,
        provider: 'GetAnyAPI', keySetting: 'GETANYAPI_KEY',
        async request(target, key) {
            const start = performance.now();
            const result = normalize(kind, await fetchPage(kind, parameters(target), key), target);
            if (performance.now() - start > 10000) throw Object.assign(Error('Timeout'), { statusCode: 504 });
            return result;
        },
        normalize: result => result
    }, options);
}

module.exports = { endpoints, createZillowLookup };
