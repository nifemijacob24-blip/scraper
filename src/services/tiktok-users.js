const { createSearch } = require('./getanyapi-search');
const { normalize } = require('../scrapers/tiktok-users');
const endpoint = '/v1/tiktok/search/users';

function createUserSearch(options) {
    return createSearch({ endpoint, normalize, allowCache: false,
        parameters: ({ query, trim, cursor }) => ({ query, trim, cursor }) }, options);
}

module.exports = { endpoint, createUserSearch, getUserSearch: createUserSearch() };
