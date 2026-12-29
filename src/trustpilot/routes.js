const { domainName } = require('../scrapers/trustpilot');
const { endpoints, createTrustpilotLookup } = require('../services/trustpilot-orchestrator');
const { searchHandler } = require('../tiktok/search');

function targetFor(kind, params) {
    if (params.cache_max_age !== undefined) throw Error('Omit cache_max_age for Trustpilot requests.');
    if (kind === 'search') {
        const query = typeof params.query === 'string' && params.query.trim();
        if (!query || query.length > 500 || /[\x00-\x1f\x7f]/.test(query)) {
            throw Error('Provide a query of 1 to 500 characters.');
        }
        return { query };
    }

    const domain = domainName(params.domain);
    if (!domain) throw Error('Provide a company domain in domain, such as example.com.');
    const { limit = '20', sort = 'recency', stars = '' } = params;
    if (typeof limit !== 'string' || !/^[1-9]\d*$/.test(limit.trim()) || !Number.isSafeInteger(Number(limit))) {
        throw Error('Set limit to a positive whole number. The maximum is 200.');
    }
    const order = typeof sort === 'string' && sort.trim().toLowerCase();
    if (!['recency', 'recent', 'relevancy', 'auto'].includes(order)) throw Error('Set sort to recency, recent, relevancy or auto.');
    if (typeof stars !== 'string' || !/^[1-5]?$/.test(stars.trim())) throw Error('Set stars to one rating from 1 to 5.');
    return { domain, limit: Math.min(Number(limit), 200), sort: order, stars: stars.trim() };
}

function trustpilotHandler(kind, options) {
    return searchHandler({
        endpoint: endpoints[kind],
        searchTarget: params => targetFor(kind, params),
        defaultLookup: createTrustpilotLookup(kind, options),
        logParams: target => kind === 'search' ? { queryLength: target.query.length } : { ...target }
    }, options);
}

module.exports = { trustpilotHandler, targetFor };
