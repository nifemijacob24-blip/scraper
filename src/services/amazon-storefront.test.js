const test = require('node:test');
const assert = require('node:assert/strict');
const axios = require('axios');
const { targetFor } = require('../amazon/routes');
const { read, normalize } = require('../scrapers/amazon');
const { check, asin, url } = require('./amazon-checks');
const proxy = 'http://proxy.example:8080';
check('storefront');

test('GET /v1/amazon/storefront validates creator and returns distinct products with nullable fields', async t => {
    for (const bad of [url.replace('.com', '.com.evil.example'), url + '/other', url.replace('www.', 'user@'), url + '/..']) {
        assert.throws(() => targetFor('storefront', { url: bad }));
    }
    const target = targetFor('storefront', { url: url + '?ref=tracking' });
    assert.equal(target.url, url);
    const image = 'https://m.media-amazon.com/images/I/book.jpg';
    const card = '<li class="feed-carousel-element-container" data-asin="amzn1.asin.' + asin + '"><img alt="Product image" src="' + image + '"></li>';
    t.mock.method(axios, 'get', async () => ({ data: '<link rel="canonical" href="' + url + '">' + card + card }));
    const result = normalize(await read(target, proxy), target).data;
    assert.equal(result.products.length, 1);
    assert.equal(result.products[0].price, null);
    assert.equal(result.products[0].name, null);
    const pick = { url: url + '/getProductDetails/' + asin, image, price: 15 };
    assert.equal(normalize({ trendingPicks: [pick] }, target).data.products[0].asin, asin);
    assert.throws(() => normalize({ trendingPicks: [pick] }, { url: url + '2' }));
});
