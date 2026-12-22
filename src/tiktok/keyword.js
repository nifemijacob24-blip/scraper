const { getKeywordSearch, endpoint } = require('../services/tiktok-keyword');
const { validCursor } = require('../scrapers/tiktok-search');
const { searchHandler } = require('./search');

function searchTarget({ query, region, date_posted = 'all-time', sort_by = 'relevance', cursor, trim = 'false', cache_max_age }) {
    if (typeof query !== 'string' || !query.trim() || /[\x00-\x1f\x7f]/.test(query)) {
        throw Error('Provide a non-empty search term in query.');
    }
    if (region !== undefined && (typeof region !== 'string' || !/^[a-z]{2}$/i.test(region))) {
        throw Error('Set region to a two-letter country code such as US or NG.');
    }
    if (!['yesterday', 'this-week', 'this-month', 'last-3-months', 'last-6-months', 'all-time'].includes(date_posted)) {
        throw Error('Set date_posted to yesterday, this-week, this-month, last-3-months, last-6-months or all-time.');
    }
    if (!['relevance', 'most-liked', 'date-posted'].includes(sort_by)) throw Error('Set sort_by to relevance, most-liked or date-posted.');
    if (!['true', 'false'].includes(trim)) throw Error('Set trim to true or false.');
    if (cursor !== undefined && !validCursor(cursor)) {
        throw Error('Use the cursor from the previous page, or omit cursor to start over.');
    }
    if (cache_max_age !== undefined && !['1d', '3d', '7d', '14d', '30d'].includes(cache_max_age)) {
        throw Error('Invalid cache_max_age.');
    }
    return { query: query.trim(), region: region?.toUpperCase(), date_posted, sort_by, trim, cursor, cache_max_age };
}

function keywordSearch(options) {
    return searchHandler({ endpoint, searchTarget, defaultLookup: getKeywordSearch }, options);
}

module.exports = { keywordSearch, searchTarget };
