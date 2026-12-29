const test = require('node:test');
const assert = require('node:assert/strict');
const axios = require('axios');
const { targetFor } = require('../amazon/routes');
const { read, normalize } = require('../scrapers/amazon');
const { check, asin, url } = require('./amazon-checks');
const proxy = 'http://proxy.example:8080';
check('search');

test('GET /v1/amazon/search uses GetAnyAPI only after both proxies fail and preserves the US page URL', async t => {
    const { createAmazonLookup } = require('./amazon-orchestrator');
    const calls = [];
    const post = t.mock.method(axios, 'post', async () => {
        calls.push('managed');
        return { data: { output: { found: true, data: { items: [{ asin, title: 'Book', reviewsCount: 9 }] } } } };
    });
    const lookup = createAmazonLookup('search', { env: { GETANYAPI_KEY: 'fixture', PROXY_URL: 'dec', RAYOBYTE_PROXY_URL: 'ray' },
        notify: () => {}, read: async (_, proxy) => { calls.push(proxy); throw Error('unavailable'); } });
    const target = targetFor('search', { keyword: 'books & art', page: '2' });
    const result = await lookup(target, n => assert.equal(n, 1), 1);
    assert.deepEqual(calls, ['ray', 'dec', 'managed']);
    const [path, body] = post.mock.calls[0].arguments;
    assert.equal(path, 'https://api.getanyapi.com/v1/run/amazon.search');
    assert.deepEqual(body, { url: 'https://www.amazon.com/s?k=books%20%26%20art&page=2', limit: 20 });
    assert.equal(result.data.page, 2);
    assert.equal(result.data.products[0].reviews_count, 9);
    await assert.rejects(lookup({ ...target, marketplace: 'uk' }, assert.fail, 1), { statusCode: 502 });
    assert.equal(post.mock.callCount(), 1);
});

test('GET /v1/amazon/search rejects repeated pages and keeps first page distinct', async t => {
    const target = targetFor('search', { keyword: 'books' });
    for (const page of ['0', '1.5', '2x', ['1']]) assert.throws(() => targetFor('search', { keyword: 'x', page }));
    let page = 1;
    t.mock.method(axios, 'get', async () => ({ data: '<input id="twotabsearchtextbox" value="books"><span class="s-pagination-selected">' +
        page + '</span><div data-component-type="s-search-result" data-asin="B00000000' + page + '"><h2><span>Book</span></h2></div>' }));
    const first = normalize(await read(target, proxy), target).data;
    target.page = 2;
    await assert.rejects(read(target, proxy));
    page = 2;
    const second = normalize(await read(target, proxy), target).data;
    assert.notEqual(first.products[0].asin, second.products[0].asin);
    assert.throws(() => normalize({ page: 1, products: first.products }, target));
    assert.equal(second.page, 2);
});
