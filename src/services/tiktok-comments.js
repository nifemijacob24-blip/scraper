const { createSearch } = require('./getanyapi-search');
const { normalize } = require('../scrapers/tiktok-comments');
const endpoint = '/v1/tiktok/video/comments';

function createComments(options) {
    return createSearch({ endpoint, normalize, label: 'TikTok comments', timeoutMs: 10000,
        parameters: ({ url, cursor, trim }) => ({ url, cursor: cursor === '0' ? undefined : cursor, trim })
    }, options);
}

module.exports = { endpoint, createComments, getComments: createComments() };
