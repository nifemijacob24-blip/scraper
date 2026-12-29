const { searchHandler } = require('../tiktok/search');
const { endpoint, createLookup } = require('../services/facebook-marketplace-location-search');

function searchTarget({ query, cache_max_age, cursor, page }) {
    if (cache_max_age !== undefined) throw Error('Omit cache_max_age for this Facebook endpoint.');
    if (cursor !== undefined || page !== undefined) {
        throw Error('Omit cursor and page. Marketplace location search does not support pagination.');
    }
    if (typeof query !== 'string' || !query.trim() || query.trim().length > 500 || /[\x00-\x1f\x7f]/.test(query.trim())) {
        throw Error('Provide a non-empty query of up to 500 characters.');
    }
    return { query: query.trim() };
}

function locationSearch(options) {
    return searchHandler({ endpoint, searchTarget, defaultLookup: createLookup(),
        logParams: ({ query }) => ({ queryLength: query.length }) }, options);
}

module.exports = { locationSearch };
