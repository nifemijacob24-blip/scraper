const { createRedditSearch, endpoint } = require('../services/reddit-search');
const { searchHandler } = require('../tiktok/search');
const { validCursor } = require('../scrapers/tiktok-search');

function searchTarget(params) {
    const { filter = 'posts', sort = 'relevance', timeframe = 'all', trim = 'false' } = params;
    const query = params.q || params.query;
    const cursor = params.cursor ?? params.after;
    if (typeof query !== 'string' || !query.trim() || query.length > 500 || /[\x00-\x1f\x7f]/.test(query)) {
        throw Error('Provide a query of 1 to 500 characters.');
    }
    if (!['posts', 'comments'].includes(filter)) throw Error('Set filter to posts or comments.');
    if (!['relevance', 'hot', 'top', 'new', 'comments'].includes(sort)) throw Error('Set sort to relevance, hot, top, new or comments.');
    if (!['hour', 'day', 'week', 'month', 'year', 'all'].includes(timeframe)) {
        throw Error('Set timeframe to hour, day, week, month, year or all.');
    }
    if (!['true', 'false'].includes(trim)) throw Error('Use true or false for trim.');
    if (cursor !== undefined && !validCursor(cursor)) throw Error('Use the cursor from the previous page, or omit cursor to start over.');
    if (params.cache_max_age !== undefined) throw Error('Omit cache_max_age for Reddit search.');
    return { query: query.trim(), cursor, filter, sort, timeframe, trim };
}

function redditSearch(options) {
    return searchHandler({ endpoint, searchTarget, defaultLookup: createRedditSearch(options),
        logParams: ({ query, filter, sort, timeframe, cursor, trim }) =>
            ({ queryLength: query.length, filter, sort, timeframe, paginated: !!cursor, trim }) }, options);
}

module.exports = { redditSearch, searchTarget };
