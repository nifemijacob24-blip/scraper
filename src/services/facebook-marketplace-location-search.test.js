const test = require('node:test');
const assert = require('node:assert/strict');
const { IncomingMessage, ServerResponse } = require('node:http');
const express = require('express');
const axios = require('axios');
const { endpoint, createLookup } = require('./facebook-marketplace-location-search');
const { locationSearch } = require('../facebook/marketplace-location-search');
const { normalize } = require('../scrapers/facebook-marketplace-location-search');
const { ProfileBusyError } = require('./instagram-capacity');
const { publicApiErrors } = require('../utils/public-api-errors');
const { universalCacheMiddleware } = require('../../cacheMiddleware');

const route = 'GET ' + endpoint;
const env = { SCRAPE_CREATORS_API_KEY: 'fixture', PROXY_URL: 'unused', RAYOBYTE_PROXY_URL: 'unused2' };
const target = { query: 'Austin' };
const location = { name: 'Austin', page_id: '12345678901234567890', latitude: 41.89, longitude: -87.76,
    subtitle: 'Austin, IL', city: 'Chicago', postal_code: '60644-1112', multi_line_address: [] };
const sample = { success: true, credits_remaining: 999, credits_charged: 2, locations: [{ ...location, debug: 'secret' }] };

test(route + ' accepts explicit empty results and rejects partial or mismatched data', () => {
    assert.deepEqual(normalize({ success: true, locations: [] }, target).data, { ...target, locations: [] });
    for (const input of [{ success: true }, { ...sample, query: 'London' }, { ...sample, success: false },
        { ...sample, locations: [], message: 'blocked' }, ...[null, { latitude: 91 }, { longitude: null },
            { name: ' ' }, { page_id: 123 }, { multi_line_address: [{}] }].map(change => ({
            ...sample, locations: [location, change && { ...location, ...change }]
        }))]) assert.throws(() => normalize(input, target));
});

test(route + ' skips proxies, sends only query, shares simultaneous work and keeps subsequent calls fresh', async t => {
    const calls = [], charges = [];
    t.mock.method(axios, 'get', async (url, options) => {
        calls.push([url, options.params, options.httpsAgent, options.maxRedirects]);
        return { data: { ...sample, cached: calls.length === 2 } };
    });
    const lookup = createLookup({ env, notify: () => {} });
    const get = () => lookup(target, amount => charges.push(amount), 3);
    const results = await Promise.all([get(), get()]);
    assert.deepEqual(results.map(x => x.credits_charged), [1, 0]);
    assert.equal((await get()).credits_charged, 0);
    assert.equal((await get()).credits_charged, 1);
    assert.deepEqual(calls, Array(3).fill(['https://api.scrapecreators.com' + endpoint, target, undefined, 0]));
    assert.deepEqual(charges, [1, 1]);
});

test(route + ' provider and outage alerts are independent, sanitized and grouped through cooldown', async () => {
    let time = 0, count = 0;
    const alerts = [];
    const lookup = createLookup({ env, now: () => time, notify: e => alerts.push(e), fetchPage: async () => {
        if (++count <= 3) throw Object.assign(Error('secret'), { response: { status: 401 } });
        return sample;
    } });
    for (let i = 0; i < 4; i++) await assert.rejects(lookup(target, assert.fail, 1), { statusCode: 502 });
    assert.equal(count, 3);
    assert.deepEqual(alerts.map(a => a.stage), ['ScrapeCreators', 'Endpoint']);
    assert.ok(alerts.every(a => a.endpoint === endpoint && a.params.method === 'GET' && a.params.platform === 'Facebook'));
    assert.doesNotMatch(JSON.stringify(alerts), /secret|Austin/);
    time = 300001;
    assert.equal((await lookup(target, () => {}, 1)).credits_charged, 1);
});

test(route + ' validates HTTP, rejects caching and pagination, charges atomically and sanitizes failures', async () => {
    const app = express(), logs = [], alerts = [];
    let mode = 'success', calls = 0, debits = 0;
    const lookup = createLookup({ env, notify: a => alerts.push(a), runLookup: async work => {
        if (mode === 'busy') throw new ProfileBusyError();
        return work();
    }, fetchPage: async () => {
        calls++;
        if (mode === 'timeout') throw Object.assign(Error('secret'), { code: 'ERR_CANCELED' });
        if (mode === 'partial') return { success: true };
        return sample;
    } });
    app.use('/v1', publicApiErrors, universalCacheMiddleware);
    app.get(endpoint, (req, res, next) => { req.user = { credits: mode === 'low' ? 0 : 3 }; next(); },
        locationSearch({ lookup, logApiRequest: (_, ...args) => logs.push(args),
            chargeProfile: async (_, cost) => {
                assert.equal(cost, 1);
                if (mode === 'failed debit') throw Object.assign(Error('secret'), { statusCode: 403 });
                debits++;
                return 2;
            } }));
    async function send(status, params = 'query=%20Austin%20') {
        const req = new IncomingMessage(null);
        req.method = 'GET';
        req.url = endpoint + '?' + params;
        const res = new ServerResponse(req);
        const body = JSON.parse(await new Promise((resolve, reject) => {
            res.end = resolve;
            app.handle(req, res, reject);
        }));
        assert.equal(res.statusCode, status);
        assert.equal(res.getHeader('cache-control'), 'private, no-store');
        if (status === 503) assert.equal(res.getHeader('retry-after'), '5');
        assert.equal(body.credits_charged, status === 200 ? 1 : 0);
        assert.equal(body.success, status === 200);
        assert.doesNotMatch(JSON.stringify(body), /secret|scrapecreators/i);
        return body;
    }
    for (const q of ['', 'query=%20', 'query=A&query=B', 'query=' + 'a'.repeat(501)]) {
        assert.match((await send(400, q)).error, /query/);
    }
    assert.match((await send(400, 'query=A&cache_max_age=1d')).error, /cache_max_age/);
    assert.match((await send(400, 'query=A&cursor=abc')).error, /pagination/);
    mode = 'low'; await send(403);
    mode = 'busy'; await send(503);
    assert.equal(calls, 0);
    assert.equal(alerts[0].stage, 'Queue');
    mode = 'failed debit'; await send(403);
    mode = 'success';
    assert.deepEqual(await send(200), { success: true, ...target, locations: [location],
        credits_remaining: 2, credits_charged: 1 });
    mode = 'partial'; await send(502);
    mode = 'timeout'; await send(504);
    assert.equal(calls, 4);
    assert.equal(debits, 1);
    assert.equal(logs.length, 12);
    assert.deepEqual(logs[9], [endpoint, 1, { queryLength: 6 }, 200]);
});
