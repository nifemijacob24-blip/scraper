const { accountTarget } = require('./account');
const { searchHandler } = require('./search');
const { endpoint, getProfile } = require('../services/tiktok-profile');

function profileTarget({ handle, user_id, cache_max_age }) {
    const account = accountTarget(handle, user_id);
    if (cache_max_age !== undefined && !['1d', '3d', '7d', '14d', '30d'].includes(cache_max_age)) {
        throw Error('Invalid cache_max_age.');
    }
    return { ...account, cache_max_age };
}

function profile(options) {
    return searchHandler({ endpoint, searchTarget: profileTarget, defaultLookup: getProfile,
        logParams: ({ handle, user_id, cache_max_age }) => ({
            byHandle: !!handle, byId: !!user_id, cache_max_age
        }) }, options);
}

module.exports = { profile, profileTarget };
