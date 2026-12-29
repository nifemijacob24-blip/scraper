const { createSearch } = require('./tiktok-search');
const { normalize } = require('../scrapers/linkedin-search-posts');
const endpoint = '/v1/linkedin/search/posts';

function createSearchPosts(options) {
    return createSearch({ endpoint, normalize, platform: 'LinkedIn', label: 'LinkedIn post search',
        timeoutMs: 9800, parameters: ({ query, date_posted, cursor, trim }) => ({ query, date_posted, cursor, trim })
    }, options);
}

module.exports = { endpoint, createSearchPosts, getSearchPosts: createSearchPosts() };
