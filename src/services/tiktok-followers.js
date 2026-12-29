const { createSearch } = require('./getanyapi-search');
const { normalize } = require('../scrapers/tiktok-followers');
const endpoint = '/v1/tiktok/user/followers';

function createFollowers(options) {
    return createSearch({ endpoint, normalize, label: 'TikTok followers', allowCache: false,
        parameters: ({ handle, user_id, min_time, trim }) => ({ handle, user_id, min_time, trim }) }, options);
}

module.exports = { endpoint, createFollowers, getFollowers: createFollowers() };
