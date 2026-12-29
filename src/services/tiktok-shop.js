const { createSearch } = require('./getanyapi-search');
const { normalize } = require('../scrapers/tiktok-shop');

const endpoints = {
    product: '/v1/tiktok/product',
    reviews: '/v1/tiktok/shop/product/reviews',
    products: '/v1/tiktok/shop/products',
    search: '/v1/tiktok/shop/search'
};

function createShopLookup(name, options) {
    // The public tabs served challenges or redirected to a 404 through both proxies.
    return createSearch({ endpoint: endpoints[name], label: 'TikTok Shop ' + name, timeoutMs: 9800,
        normalize: (raw, target) => normalize(name, raw, target),
        parameters: ({ id, method, cache_max_age, ...params }) => params
    }, options);
}

module.exports = { endpoints, createShopLookup };
