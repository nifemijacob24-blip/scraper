const { createSearch } = require('./tiktok-search');
const { fetchListings, normalize } = require('../scrapers/yellowpages');

const endpoint = '/v1/yellowpages/search';

function createYellowpagesLookup({ fetchPage = fetchListings, ...options } = {}) {
    return createSearch({
        endpoint, platform: 'Yellow Pages', label: 'Yellow Pages search',
        provider: 'Apify', keySetting: 'APIFY_API_TOKEN',
        parameters: ({ term, location, page }) => ({ term, location, page }),
        async request(target, key) {
            const start = performance.now();
            const result = normalize(await fetchPage(target, key), target);
            if (performance.now() - start > 10000) throw Object.assign(Error('Timeout'), { statusCode: 504 });
            return result;
        },
        normalize: result => result
    }, options);
}

module.exports = { endpoint, createYellowpagesLookup };
