const { accountTarget } = require('./account');
const { searchHandler } = require('./search');
const { endpoint, getProfileRegion } = require('../services/tiktok-profile-region');

function regionTarget({ handle, cache_max_age }) {
    if (handle === undefined) throw Error('Provide a TikTok handle with up to 24 letters, numbers, underscores or periods.');
    const account = accountTarget(handle);
    if (cache_max_age !== undefined) throw Error('Profile region requires fresh results. Omit cache_max_age.');
    return { handle: account.handle };
}

function profileRegion(options) {
    return searchHandler({ endpoint, searchTarget: regionTarget, defaultLookup: getProfileRegion,
        logParams: ({ handle }) => ({ handleLength: handle.length }) }, options);
}

module.exports = { profileRegion, regionTarget };
