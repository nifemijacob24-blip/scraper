const { createSearch } = require('./getanyapi-search');
const { normalize } = require('../scrapers/tiktok-profile-videos');
const endpoint = '/v1/tiktok/profile/videos';

function createProfileVideos(options) {
    return createSearch({ endpoint, providerPath: '/v3/tiktok/profile/videos', normalize,
        label: 'TikTok profile videos', timeoutMs: 10000,
        parameters: ({ handle, user_id, sort_by, max_cursor, region, trim, include_pinned }) =>
            ({ handle, user_id, sort_by, max_cursor, region, trim, include_pinned })
    }, options);
}

module.exports = { endpoint, createProfileVideos, getProfileVideos: createProfileVideos() };
