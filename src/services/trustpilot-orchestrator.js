const { createSearch } = require('./getanyapi-search');
const { request } = require('./trustpilot-fallback');
const { normalize } = require('../scrapers/trustpilot');

const endpoints = { reviews: '/v1/trustpilot/reviews', search: '/v1/trustpilot/search' };

function createTrustpilotLookup(kind, { env = process.env, fetchPage = request, ...options } = {}) {
    const reviews = kind === 'reviews';
    const keySetting = reviews ? (env.ANYAPI_KEY?.trim() ? 'ANYAPI_KEY' : 'GETANYAPI_KEY') : 'SOCIALCRAWL_API_KEY';
    return createSearch({
        endpoint: endpoints[kind], platform: 'Trustpilot', label: 'Trustpilot ' + kind,
        provider: reviews ? 'GetAnyAPI' : 'SocialCrawl', keySetting,
        parameters: ({ domain, limit, sort, stars, query }) => reviews ? { domain, limit, sort, stars } : { query },
        async request(target, key) {
            const start = performance.now();
            const result = normalize(kind, await fetchPage(kind, target, key), target);
            if (performance.now() - start > 10000) throw Object.assign(Error('Timeout'), { statusCode: 504 });
            return result;
        },
        normalize: result => result
    }, { ...options, env });
}

module.exports = { endpoints, createTrustpilotLookup };
