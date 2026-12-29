const { createSearch } = require('./getanyapi-search');
const { normalize } = require('../scrapers/tiktok-keyword');
const endpoint = '/v1/tiktok/search/keyword';

function createKeywordSearch(options) {
    return createSearch({ endpoint, normalize, allowCache: true,
        parameters: ({ query, region, date_posted, sort_by, trim, cursor }) => ({ query, region, date_posted, sort_by, trim, cursor }) }, options);
}

module.exports = { endpoint, createKeywordSearch, getKeywordSearch: createKeywordSearch() };
