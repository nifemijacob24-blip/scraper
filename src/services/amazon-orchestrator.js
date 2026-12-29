const { createSearch } = require('./tiktok-search');
const { proxyLookup } = require('./tiktok-proxies');
const { read, normalize } = require('../scrapers/amazon');
const { fetchAmazon } = require('./amazon-fallback');

function createAmazonLookup(kind, { env = process.env, now = Date.now, read: reader = read,
    fetchPage = fetchAmazon, ...options } = {}) {
    const shop = kind === 'storefront';
    const proxies = proxyLookup({ env, now, read: reader, normalize });
    return createSearch({
        endpoint: '/v1/amazon/' + kind, label: 'Amazon ' + kind, platform: 'Amazon',
        provider: shop ? 'ScrapeCreators' : 'GetAnyAPI',
        keySetting: shop ? 'SCRAPE_CREATORS_API_KEY' : (env.GETANYAPI_KEY?.trim() ? 'GETANYAPI_KEY' : 'ANYAPI_KEY'),
        parameters: ({ asin, keyword, marketplace, page, url }) => ({ asin, keyword, marketplace, page, url }),
        async publicLookup(target, warn) {
            const result = await proxies(target, warn);
            // GetAnyAPI only documents explicit page selection for US searches.
            if (!result && target.page > 1 && target.marketplace !== 'us') {
                throw Object.assign(Error('Page unavailable'), { statusCode: 502 });
            }
            return result;
        },
        async request(target, key) {
            const start = performance.now();
            const raw = await fetchPage(target, key);
            const result = normalize(raw, target);
            if (performance.now() - start > 10000) throw Object.assign(Error('Timeout'), { statusCode: 504 });
            if (raw.cached === true || raw.credits_charged === 0) result.credits_charged = 0;
            return result;
        },
        normalize: result => result
    }, { env, now, ...options });
}

module.exports = { createAmazonLookup };
