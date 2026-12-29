const { searchHandler } = require('../tiktok/search');
const { endpoint, getSearchPosts } = require('../services/linkedin-search-posts');

const paginationError = 'Use the returned cursor from 1 to 11 or omit it to restart the search.';
function searchTarget({ query, cursor, date_posted, trim, cache_max_age }) {
    if (typeof query !== 'string' || !query.trim()) throw Error('Provide a non-empty search term in query.');
    if (cursor !== undefined && (typeof cursor !== 'string' || !/^(?:[1-9]|1[01])$/.test(cursor))) {
        throw Error(paginationError);
    }
    if (date_posted !== undefined && !['last-hour', 'last-day', 'last-week', 'last-month', 'last-year'].includes(date_posted)) {
        throw Error('Set date_posted to last-hour, last-day, last-week, last-month or last-year.');
    }
    if (trim !== undefined && !['true', 'false'].includes(trim)) throw Error('Set trim to true or false.');
    if (cache_max_age !== undefined) throw Error('LinkedIn post search requires fresh results. Omit cache_max_age.');
    return { query: query.trim(), date_posted, cursor, trim };
}

function searchPosts(options) {
    return searchHandler({ endpoint, searchTarget, defaultLookup: getSearchPosts, paginationError }, options);
}

module.exports = { searchTarget, searchPosts };
