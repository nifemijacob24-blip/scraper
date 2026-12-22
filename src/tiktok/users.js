const { getUserSearch, endpoint } = require('../services/tiktok-users');
const { validCursor } = require('../scrapers/tiktok-search');
const { searchHandler } = require('./search');

function searchTarget({ query, cursor, trim = 'false', cache_max_age }) {
    if (typeof query !== 'string' || !query.trim() || /[\x00-\x1f\x7f]/.test(query)) {
        throw Error('Provide a non-empty search term in query.');
    }
    if (!['true', 'false'].includes(trim)) throw Error('Set trim to true or false.');
    if (cursor !== undefined && !validCursor(cursor)) {
        throw Error('Use the cursor from the previous page, or omit cursor to start over.');
    }
    if (cache_max_age !== undefined) {
        throw Error('User search requires fresh results. Omit cache_max_age.');
    }
    return { query: query.trim(), trim, cursor };
}

function userSearch(options) {
    return searchHandler({ endpoint, searchTarget, defaultLookup: getUserSearch }, options);
}

module.exports = { userSearch, searchTarget };
