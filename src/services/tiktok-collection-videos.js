const { createSearch } = require('./tiktok-search');
const { normalize } = require('../scrapers/tiktok-collection-videos');
const endpoint = '/v1/tiktok/collection/videos';

function createCollectionVideos(options) {
    return createSearch({ endpoint, normalize, label: 'TikTok collection videos', timeoutMs: 10000,
        parameters: ({ url, cursor }) => ({ url, cursor })
    }, options);
}

module.exports = { endpoint, createCollectionVideos, getCollectionVideos: createCollectionVideos() };
