const test = require('node:test');
const assert = require('node:assert/strict');
const axios = require('axios');
const { targetFor } = require('../amazon/routes');
const { read, normalize } = require('../scrapers/amazon');
const { check, asin, url } = require('./amazon-checks');
const proxy = 'http://proxy.example:8080';
check('product');

test('GET /v1/amazon/product maps GetAnyAPI results and separates missing products from operation errors', async t => {
    const { createAmazonLookup } = require('./amazon-orchestrator');
    const target = targetFor('product', { asin });
    const product = { asin, title: 'Book', url: 'https://www.amazon.com/dp/' + asin, features: ['Hardback'],
        reviewsCount: 3, inStock: false, image: 'https://m.media-amazon.com/images/I/book.jpg' };
    let output = { found: true, data: { items: [product] } };
    const post = t.mock.method(axios, 'post', async () => {
        if (!output) throw Object.assign(Error('secret'), { response: { status: 404 } });
        return { data: { output, costUsd: 1, provider: 'secret', replayed: true } };
    });
    const lookup = createAmazonLookup('product', { env: { ANYAPI_KEY: 'fixture' }, notify: () => {} });
    const result = await lookup(target, assert.fail, 1);
    const [path, body, config] = post.mock.calls[0].arguments;
    assert.equal(path, 'https://api.getanyapi.com/v1/run/amazon.product');
    assert.equal(body.url, product.url + '?th=1&psc=1');
    assert.equal(config.headers.Authorization, 'Bearer fixture');
    assert.equal(result.credits_charged, 0);
    assert.equal(result.data.data.availability, 'Out of stock');
    assert.equal(result.data.data.reviews_count, 3);
    assert.deepEqual(result.data.data.description, ['Hardback']);
    assert.doesNotMatch(JSON.stringify(result), /secret|costUsd/);
    output = { found: false, reason: 'not_found', data: null };
    await assert.rejects(lookup(target, assert.fail, 1), { statusCode: 404 });
    output = null;
    await assert.rejects(lookup(target, assert.fail, 1), { statusCode: 502 });
});

test('GET /v1/amazon/product validates identity, locale and missing counts', async t => {
    const target = targetFor('product', { asin, marketplace: 'de' });
    for (const bad of [{ asin: 'short' }, { asin, marketplace: 'constructor' }, { asin: [asin] }]) {
        assert.throws(() => targetFor('product', bad));
    }
    let id = asin;
    t.mock.method(axios, 'get', async path => {
        assert.match(path, /^https:\/\/www\.amazon\.de\/dp\//);
        return { data: '<input id="ASIN" value="' + id + '"><span id="productTitle">Book</span><span id="price_inside_buybox">1.234,56 €</span>' };
    });
    const result = normalize(await read(target, proxy), target).data.data;
    assert.equal(result.price, 1234.56);
    assert.equal(result.reviews_count, null);
    id = 'B000000001';
    await assert.rejects(read(target, proxy));
    assert.throws(() => normalize({ asin: id, title: 'Book' }, target));
});
