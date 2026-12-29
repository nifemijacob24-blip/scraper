const { createSearch } = require('./getanyapi-search');
const { normalize } = require('../scrapers/tiktok-profile-region');
const endpoint = '/v1/tiktok/profile/region';

function createProfileRegion(options) {
    return createSearch({ endpoint, normalize, label: 'TikTok profile region', timeoutMs: 10000,
        parameters: ({ handle }) => ({ handle }) }, options);
}

module.exports = { endpoint, createProfileRegion, getProfileRegion: createProfileRegion() };
