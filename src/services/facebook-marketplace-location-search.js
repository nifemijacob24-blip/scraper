const axios = require('axios');
const { createSearch } = require('./tiktok-search');
const { normalize } = require('../scrapers/facebook-marketplace-location-search');

const endpoint = '/v1/facebook/marketplace/location/search';
const parameters = ({ query }) => ({ query });

async function managed(target, key) {
    const { data } = await axios.get('https://api.scrapecreators.com' + endpoint, {
        params: parameters(target), headers: { 'x-api-key': key, Accept: 'application/json' },
        signal: AbortSignal.timeout(9800), maxRedirects: 0, maxContentLength: 512 * 1024
    });
    return data;
}

// The public city page contains listings, not the location picker suggestions.
function createLookup({ fetchPage = managed, ...options } = {}) {
    return createSearch({
        endpoint, parameters, platform: 'Facebook', label: 'Facebook Marketplace location search',
        normalize: result => result,
        async request(target, key) {
            const start = performance.now();
            const result = normalize(await fetchPage(target, key), target);
            if (performance.now() - start > 10000) throw Object.assign(Error('Timeout'), { statusCode: 504 });
            return result;
        }
    }, options);
}

module.exports = { endpoint, createLookup };
