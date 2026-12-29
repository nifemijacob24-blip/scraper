const { accountTarget } = require('./account');
const { searchHandler } = require('./search');
const { endpoint, getProfileVideos } = require('../services/tiktok-profile-videos');

function videosTarget({ handle, user_id, sort_by = 'latest', max_cursor, region, trim = 'false',
    include_pinned = 'true', cache_max_age }) {
    const account = accountTarget(handle, user_id);
    if (!['latest', 'popular'].includes(sort_by)) throw Error('Set sort_by to latest or popular.');
    if (max_cursor !== undefined && (typeof max_cursor !== 'string' || (!/^\d{1,20}$/.test(max_cursor) &&
        !(account.handle && !account.user_id && !region && sort_by === 'latest' && include_pinned === 'true' &&
            require('../services/getanyapi').apiKey() && require('../scrapers/tiktok-search').validCursor(max_cursor))))) {
        throw Error('Use max_cursor from the previous page or omit it to start over.');
    }
    if (region !== undefined && (typeof region !== 'string' || !/^[a-z]{2}$/i.test(region))) {
        throw Error('Set region to a two-letter country code such as US or NG.');
    }
    if (!['true', 'false'].includes(trim)) throw Error('Set trim to true or false.');
    if (!['true', 'false'].includes(include_pinned)) throw Error('Set include_pinned to true or false.');
    if (cache_max_age !== undefined) throw Error('Profile videos require fresh results. Omit cache_max_age.');
    return { ...account, sort_by, max_cursor, region: region?.toUpperCase(), trim, include_pinned };
}

function profileVideos(options) {
    return searchHandler({ endpoint, searchTarget: videosTarget, defaultLookup: getProfileVideos,
        logParams: ({ handle, user_id, max_cursor, ...filters }) => ({
            ...filters, byHandle: !!handle, byId: !!user_id, paginated: !!max_cursor
        }), paginationError: 'Use max_cursor from the previous page or omit it to start over.' }, options);
}

module.exports = { profileVideos, videosTarget };
