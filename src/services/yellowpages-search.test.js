const test = require('node:test');
const assert = require('node:assert/strict');
const { IncomingMessage, ServerResponse } = require('node:http');
const express = require('express');
const axios = require('axios');
const { publicApiErrors } = require('../utils/public-api-errors');
const { universalCacheMiddleware } = require('../../cacheMiddleware');
const { ProfileBusyError } = require('./instagram-capacity');
const { endpoint, createYellowpagesLookup } = require('./yellowpages-search');
const { searchTarget, yellowpagesSearch } = require('../yellowpages/search');
const { normalize, searchUrl } = require('../scrapers/yellowpages');

const env = { APIFY_API_TOKEN: 'fixture', PROXY_URL: 'unused', RAYOBYTE_PROXY_URL: 'unused' };
const target = { term: 'Heat & AC + repair', location: 'Austin, TX', page: 1 };
const listing = { name: 'Example', address: 'One Street', phone: '555-0100', website: 'https://example.org/',
    rating: 4.5, reviewCount: 0, reviewSnippet: 'Helpful', categories: ['Repairs'],
    url: 'https://www.yellowpages.com/austin-tx/mip/example-123', secret: 'hidden' };

test('GET /v1/yellowpages/search encodes the requested page and keeps the actor and transport bounded', async t => {
    const calls = [];
    t.mock.method(axios, 'post', async (url, input, config) => {
        assert.equal(url, 'https://api.apify.com/v2/actors/dainty_screw~advanced-yellowpages-scraper/run-sync-get-dataset-items');
        assert.equal(config.headers.Authorization, 'Bearer fixture');
        assert.equal(config.maxRedirects, 0);
        assert.equal(config.proxy, false);
        assert.equal(config.httpsAgent.options.rejectUnauthorized, true);
        assert.equal(config.params.timeout, 9);
        assert.ok(config.signal instanceof AbortSignal);
        assert.equal(input.site, 'us');
        assert.equal(input.maxItems, 1);
        assert.deepEqual(input.proxyConfiguration, { useApifyProxy: false });
        assert.equal(input.startUrls.length, 1);
        const address = new URL(input.startUrls[0].url);
        assert.equal(address.origin + address.pathname, 'https://www.yellowpages.com/search');
        assert.equal(address.searchParams.get('search_terms'), target.term);
        assert.equal(address.searchParams.get('geo_location_terms'), target.location);
        const page = address.searchParams.get('page');
        calls.push(page);
        return { data: [{ ...listing, sourceUrl: address.href, url: '/austin-tx/mip/example-' + page }] };
    });
    const lookup = createYellowpagesLookup({ env, notify: () => {} });
    const debits = [];
    const pages = await Promise.all([1, 2].map(page => lookup({ ...target, page }, n => debits.push(n), 2)));
    assert.deepEqual(calls, ['1', '2']);
    assert.deepEqual(debits, [1, 1]);
    assert.deepEqual(pages.map(r => r.data.query.page), [1, 2]);
    assert.notEqual(pages[0].data.businesses[0].yellowpages_url, pages[1].data.businesses[0].yellowpages_url);
});

test('GET /v1/yellowpages/search rejects invalid, empty, mismatched and partial results and preserves unknown counts', () => {
    const missing = { name: 'Other', address: 'Two Street' };
    const { data } = normalize([listing, { ...listing, url: listing.url + '?source=featured' }, missing], target);
    assert.equal(data.total_results_on_page, 2);
    assert.equal(data.businesses[0].review_count, 0);
    assert.equal(data.businesses[0].rating_indicator, 4.5);
    assert.equal(data.businesses[1].review_count, null);
    assert.equal(data.businesses[1].rating, null);
    assert.equal(data.businesses[0].secret, undefined);
    for (const raw of [null, [], {}, [{ name: 'Invalid' }], [listing, {}], [{ ...listing, page: 2 }],
        [{ ...listing, sourceUrl: searchUrl({ ...target, term: 'other' }) }], [{ ...listing, rating: 10 }],
        [{ ...listing, website: 'javascript:alert(1)' }], [{ ...listing, reviewCount: -1 }],
        [{ ...listing, url: 'https://yellowpages.com.invalid/1' }]]) assert.throws(() => normalize(raw, target));
    assert.throws(() => normalize([{ ...listing, sourceUrl: searchUrl(target) }], { ...target, page: 2 }));
});

test('GET /v1/yellowpages/search shares concurrent work only, checks credit first and propagates a failed debit', async () => {
    let calls = 0;
    const debits = [];
    const lookup = createYellowpagesLookup({ env, notify: () => {}, fetchPage: async () => { calls++; return [listing]; } });
    await assert.rejects(lookup(target, assert.fail, 0), { statusCode: 403 });
    assert.equal(calls, 0);
    const run = () => lookup(target, n => debits.push(n), 1);
    const replies = await Promise.all([run(), run()]);
    assert.deepEqual(replies.map(r => r.credits_charged), [1, 0]);
    assert.equal(calls, 1);
    await assert.rejects(lookup(target, () => { throw Error('debit'); }, 1), /debit/);
    await run();
    assert.equal(calls, 3);
    assert.deepEqual(debits, [1, 1]);
    const noKey = createYellowpagesLookup({ env: {}, fetchPage: assert.fail, notify: () => {} });
    await assert.rejects(noKey(target, assert.fail, 1), { statusCode: 502 });
});

test('GET /v1/yellowpages/search pauses after three failures, sanitizes grouped alerts and resumes after five minutes', async () => {
    const alerts = [];
    let calls = 0, time = 1;
    const lookup = createYellowpagesLookup({ env, notify: a => alerts.push(a), now: () => time, fetchPage: async () => {
        if (++calls <= 3) throw Object.assign(Error('secret fixture'), { response: { status: 403 } });
        return [listing];
    } });
    for (let i = 0; i < 4; i++) await assert.rejects(lookup(target, assert.fail, 1), { statusCode: 502 });
    assert.equal(calls, 3);
    assert.deepEqual(alerts.map(a => a.stage), ['Apify', 'Endpoint']);
    assert.doesNotMatch(JSON.stringify(alerts), /Austin|secret|fixture|unused/);
    time += 300001;
    await lookup(target, n => assert.equal(n, 1), 1);
    assert.equal(calls, 4);
});

test('GET /v1/yellowpages/search HTTP validation, no cache, one log, sanitized timeouts and free overload', async t => {
    const app = express(), logs = [], charges = [], alerts = [];
    let busy = false, calls = 0;
    t.mock.method(axios, 'post', async () => {
        if (++calls === 1) return { data: [listing] };
        throw Object.assign(Error('Apify secret'), { response: { status: 408 } });
    });
    app.use('/v1', publicApiErrors, universalCacheMiddleware);
    app.get(endpoint, (req, res, next) => { req.user = { credits: Number(req.headers.balance) }; next(); },
        yellowpagesSearch({ env, notify: event => alerts.push(event),
            chargeProfile: async (user, cost) => { charges.push(cost); return user.credits - cost; },
            logApiRequest: async (_, path, cost, params, status) => logs.push({ path, cost, params, status }),
            runLookup: async task => { if (busy) throw new ProfileBusyError(); return task(); } }));
    async function send(query, status, balance = 3) {
        const req = new IncomingMessage(null);
        req.method = 'GET';
        req.url = endpoint + '?' + new URLSearchParams(query);
        req.headers.balance = String(balance);
        const res = new ServerResponse(req);
        const before = logs.length;
        const raw = await new Promise((resolve, reject) => { res.end = resolve; app.handle(req, res, reject); });
        const body = JSON.parse(raw);
        assert.equal(res.statusCode, status);
        assert.equal(res.getHeader('cache-control'), 'private, no-store');
        if (status === 503) assert.equal(res.getHeader('retry-after'), '5');
        assert.equal(body.credits_charged, status === 200 ? 1 : 0);
        assert.equal(body.success, status === 200);
        assert.doesNotMatch(JSON.stringify(body), /secret|hidden|apify|fixture/i);
        assert.equal(logs.length, before + 1);
        assert.equal(logs.at(-1).path, endpoint);
        assert.equal(logs.at(-1).cost, body.credits_charged);
        return body;
    }
    const first = { term: '  plumbers ', location: 'Austin, TX' };
    for (const patch of [{ term: '' }, { location: ' ' }, { page: 0 }, { page: '-1' },
        { page: '2x' }, { page: '1.5' }, { cache_max_age: '1d' }]) await send({ ...first, ...patch }, 400);
    assert.throws(() => searchTarget({ ...first, term: ['dup'] }));
    await send(first, 403, 0);
    busy = true;
    await send(first, 503);
    assert.equal(calls, 0);
    busy = false;
    const reply = await send(first, 200);
    assert.deepEqual(reply.query, { term: 'plumbers', location: 'Austin, TX', page: 1 });
    assert.equal(reply.credits_remaining, 2);
    assert.equal(reply.businesses.length, 1);
    await send(first, 504);
    assert.deepEqual(charges, [1]);
    assert.deepEqual(alerts.map(event => event.stage), ['Queue', 'Apify', 'Endpoint']);
    assert.doesNotMatch(JSON.stringify([logs, alerts]), /secret|fixture|Austin|plumbers/);
});
