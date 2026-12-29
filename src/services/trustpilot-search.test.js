const test = require('node:test');
const assert = require('node:assert/strict');
const axios = require('axios');
const { check, author, searchResponse } = require('./trustpilot-checks');
const { targetFor } = require('../trustpilot/routes');
const { createTrustpilotLookup } = require('./trustpilot-orchestrator');
const { normalize } = require('../scrapers/trustpilot');

check('search');

test('GET /v1/trustpilot/search calls only business search and preserves query characters', async t => {
    t.mock.method(axios, 'get', async (url, config) => {
        assert.equal(url, 'https://www.socialcrawl.dev/v1/trustpilot/business-search');
        assert.deepEqual(config.params, { query: 'A & B+C' });
        assert.equal(config.headers['x-api-key'], 'test');
        assert.equal(config.proxy, false);
        assert.equal(config.maxRedirects, 0);
        assert.ok(config.signal instanceof AbortSignal);
        assert.equal(config.httpsAgent.options.rejectUnauthorized, true);
        return { data: searchResponse };
    });
    const lookup = createTrustpilotLookup('search', { env: { SOCIALCRAWL_API_KEY: 'test', RAYOBYTE_PROXY_URL: 'unused' },
        notify: () => {} });
    await lookup(targetFor('search', { query: ' A & B+C ' }), n => assert.equal(n, 1), 1);
    for (const query of [[], '', ' ', 'x'.repeat(501)]) assert.throws(() => targetFor('search', { query }));
});

test('GET /v1/trustpilot/search distinguishes empty searches, invalid records and valid flat profiles', () => {
    const parse = data => normalize('search', { data, success: true }, { query: 'Example' }).data;
    assert.deepEqual(parse({ items: [] }), { query: 'Example', total_results: 0, businesses: [] });
    assert.equal(parse({ businesses: [author] }).businesses[0].display_name, 'Example');
    for (const data of [{}, { items: [], total: 1 }, { items: [author, author] }, { items: [{ author: {} }] },
        { items: [{ ...author, url: 'https://www.trustpilot.com/review/wrong.org' }] }]) assert.throws(() => parse(data));
});
