const test = require('node:test');
const assert = require('node:assert/strict');
const axios = require('axios');
const { check, review, reviewResponse } = require('./trustpilot-checks');
const { targetFor } = require('../trustpilot/routes');
const { createTrustpilotLookup } = require('./trustpilot-orchestrator');
const { normalize } = require('../scrapers/trustpilot');

check('reviews');

test('GET /v1/trustpilot/reviews accepts current and legacy keys, enforces filters and bypasses proxies', async t => {
    const calls = [];
    t.mock.method(axios, 'post', async (url, input, config) => {
        assert.equal(url, 'https://api.getanyapi.com/v1/run/trustpilot.reviews');
        assert.equal(config.headers.Authorization, 'Bearer test');
        assert.equal(config.proxy, false);
        assert.equal(config.maxRedirects, 0);
        assert.equal(config.httpsAgent.options.rejectUnauthorized, true);
        assert.ok(config.signal instanceof AbortSignal);
        calls.push(input);
        return { data: reviewResponse };
    });
    const query = { domain: ' Example.Org ' };
    for (const [key, extra] of [['ANYAPI_KEY', {}], ['GETANYAPI_KEY', { limit: '300', sort: 'relevancy', stars: '5' }]]) {
        const lookup = createTrustpilotLookup('reviews', { env: { [key]: 'test', PROXY_URL: 'unused' }, notify: () => {} });
        await lookup(targetFor('reviews', { ...query, ...extra }), n => assert.equal(n, 1), 1);
    }
    assert.deepEqual(calls, [
        { company: 'example.org', limit: 20, sortBy: 'recent' },
        { company: 'example.org', limit: 200, sortBy: 'relevancy', stars: '5' }
    ]);
    for (const patch of [{ domain: '../bad' }, { domain: 'https://example.org' }, { domain: '127.0.0.1' },
        { limit: '0' }, { limit: '2x' }, { stars: '3,4' }, { stars: '0' }, { sort: 'popular' }]) {
        assert.throws(() => targetFor('reviews', { ...query, ...patch }));
    }
});

test('GET /v1/trustpilot/reviews rejects mismatched, partial, duplicate and excess reviews', () => {
    const target = targetFor('reviews', { domain: 'example.org', stars: '5', limit: '2' });
    for (const items of [[], [review, review], [{ ...review, rating: 4 }], [{ ...review, url: 'https://example.org/reviews/123' }],
        [{ ...review, title: '', text: '' }], [review, review, review]]) {
        assert.throws(() => normalize('reviews', { output: { found: true, data: { items } } }, target));
    }
    assert.throws(() => normalize('reviews', { output: { found: true, data: { domain: 'other.org', items: [review] } } }, target));
    assert.equal(normalize('reviews', { ...reviewResponse, replayed: true }, target).cached, true);
});
