const { createSearch } = require('./tiktok-search');
const { proxyLookup } = require('./tiktok-proxies');
const { readAds, normalize } = require('../scrapers/linkedin-ads-search');
const endpoint = '/v1/linkedin/ads/search';

function createAdsLookup({ env = process.env, now = Date.now, read = readAds, ...options } = {}) {
    function mode() {
        const publicLookup = proxyLookup({ env, now, read, normalize });
        return createSearch({ endpoint, publicLookup, normalize, platform: 'LinkedIn', label: 'LinkedIn ad search',
            timeoutMs: 9800,
            parameters: ({ company, keyword, companyId, countries, startDate, endDate, paginationToken }) =>
                ({ company, keyword, companyId, countries, startDate, endDate, paginationToken })
        }, { env, now, ...options });
    }
    const first = mode(), continuation = mode();
    return (target, ...args) => (target.paginationToken ? continuation : first)(target, ...args);
}

module.exports = { endpoint, createAdsLookup, getAds: createAdsLookup() };
