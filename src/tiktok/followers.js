const { endpoint, getFollowers } = require('../services/tiktok-followers');
const { accountTarget } = require('./account');
const { searchHandler } = require('./search');

function followerTarget({ handle, user_id, min_time, trim = 'false', cache_max_age }) {
    const account = accountTarget(handle, user_id);
    if (min_time !== undefined && (typeof min_time !== 'string' || (!/^(0|[1-9]\d{0,9})$/.test(min_time) &&
        !(account.handle && !account.user_id && require('../services/getanyapi').apiKey() &&
            require('../scrapers/tiktok-search').validCursor(min_time))))) {
        throw Error('Use min_time from the previous page or omit it to restart.');
    }
    if (!['true', 'false'].includes(trim)) throw Error('Set trim to true or false.');
    if (cache_max_age !== undefined) throw Error('Followers require fresh results. Omit cache_max_age.');
    return { ...account, min_time, trim };
}

function followers(options) {
    return searchHandler({ endpoint, searchTarget: followerTarget, defaultLookup: getFollowers,
        logParams: ({ handle, user_id, trim, min_time }) => ({
            byHandle: !!handle, byId: !!user_id, trim, paginated: !!min_time
        }), paginationError: 'Use min_time from the previous page or omit it to restart.' }, options);
}

module.exports = { followers, followerTarget };
