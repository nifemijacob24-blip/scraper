const test = require('node:test');
const assert = require('node:assert/strict');
const { once } = require('node:events');
const express = require('express');
const axios = require('axios');
const { endpoint, createGoogleSearch } = require('./google-search');
const { googleSearch, searchTarget } = require('../google/search');
const { ProfileBusyError } = require('./instagram-capacity');
const { publicApiErrors } = require('../utils/public-api-errors');
const { universalCacheMiddleware } = require('../../cacheMiddleware');

const env = { PROXY_URL: 'primary', RAYOBYTE_PROXY_URL: 'backup', SCRAPE_CREATORS_API_KEY: 'fixture' };
const target = searchTarget({ query: 'Node.js documentation' });
const row = { title: 'Docs', url: 'https://nodejs.org/docs/', description: 'API reference' };
const options = { env, fetchPage: assert.fail, notify: () => {} };
const charge = n => assert.equal(n, 1);

test('GET /v1/google/search skips a cooling primary and preserves complex queries and one debit', async t => {
    let now = 1;
    const query = 'site:facebook.com ("First phrase?" OR "Another (example)" OR "It\'s quoted")';
    const input = searchTarget({ query, region: 'us', page: '1' });
    const calls = [], costs = [], alerts = [];
    t.mock.method(axios, 'post', async (_, body) => {
        calls.push('backup');
        assert.deepEqual(body, { query, gl: 'us', page: 1 });
        return { data: { output: { found: true, data: { query, results: [{ link: row.url, title: row.title }] } } } };
    });
    const lookup = createGoogleSearch({ env: { ...env, GETANYAPI_KEY: 'fixture' }, now: () => now,
        notify: event => alerts.push(event), fetchPage: async q => {
            calls.push('primary');
            assert.equal(q.query, query);
            assert.equal(q.region, 'US');
            assert.equal(q.page, 1);
            if (now === 1) throw Object.assign(Error('private'), { code: 'ETIMEDOUT' });
            return { success: true, results: [row] };
        } });
    const run = () => lookup(input, n => costs.push(n), 5);
    for (let n = 0; n < 3; n++) await assert.rejects(run(), { statusCode: 504 });
    assert.equal(alerts[0].stage, 'ScrapeCreators');
    await assert.rejects(lookup({ ...input, date_posted: 'last-month' }, assert.fail, 5), { statusCode: 502 });
    const shared = await Promise.all([run(), run()]);
    assert.deepEqual(shared.map(r => r.credits_charged), [1, 0]);
    now += 300001;
    await run();
    assert.deepEqual(calls, ['primary', 'primary', 'primary', 'backup', 'primary']);
    assert.deepEqual(costs, [1, 1]);
    assert.doesNotMatch(JSON.stringify(alerts), /private|fixture|facebook/);
});

test('GET /v1/google/search calls only ScrapeCreators even with both proxies configured', async t => {
    const visits = [], alerts = [];
    t.mock.method(axios, 'get', async (url, config) => {
        visits.push(url);
        assert.equal(config.headers['x-api-key'], 'fixture');
        assert.equal(config.maxRedirects, 0);
        assert.deepEqual(config.params, { query: target.query, page: 11, region: 'NG', date_posted: 'last-week' });
        return { data: { success: true, credits_charged: 7, credits_remaining: 123, results: [{ ...row, debug: 'private' }, row] } };
    });
    const lookup = createGoogleSearch({ env, notify: event => alerts.push(event) });
    const response = await lookup(searchTarget({ query: target.query, page: '11', region: 'ng',
        date_posted: 'last-week', cache_max_age: '1d' }), charge, 1);
    assert.deepEqual(response, { data: { results: [row] }, credits_charged: 1 });
    await assert.rejects(createGoogleSearch({ env: { PROXY_URL: 'primary' }, notify: () => {} })(target, assert.fail, 1), { statusCode: 502 });
    assert.deepEqual(visits, ['https://api.scrapecreators.com/v1/google/search']);
    assert.deepEqual(alerts, []);
});

test('provider cooldown and grouped outage alerts avoid retries and redact secrets', async () => {
    let now = 1000, calls = 0;
    const alerts = [];
    const lookup = createGoogleSearch({ ...options, now: () => now, notify: e => { alerts.push(e); throw Error(); },
        fetchPage: async () => {
            if (++calls <= 3) throw Object.assign(Error('secret'), { response: { status: 429 } });
            return { success: true, results: [] };
        } });
    for (const statusCode of [429, 429, 429, 502]) await assert.rejects(lookup(target, assert.fail, 1), { statusCode });
    assert.equal(calls, 3);
    assert.deepEqual(alerts.map(e => e.stage), ['ScrapeCreators', 'Endpoint']);
    assert.doesNotMatch(JSON.stringify(alerts), /secret|Node.js|fixture/);
    now += 300001;
    assert.deepEqual((await lookup(target, charge, 1)).data.results, []);
});

test('cache opt-in isolates all options, coalesces identical work, and waits for debit', async () => {
    let reads = 0;
    const lookup = createGoogleSearch({ ...options, fetchPage: async () => { reads++; return { success: true, results: [row] }; } });
    const cached = { ...target, cache_max_age: '1d' };
    await assert.rejects(lookup(cached, () => { throw Error('debit'); }, 1), /debit/);
    const pair = await Promise.all([lookup(cached, charge, 1), lookup(cached, assert.fail, 2), lookup(target, charge, 1)]);
    assert.deepEqual(pair.map(r => r.credits_charged), [1, 0, 1]);
    assert.equal((await lookup(cached, assert.fail, 1)).credits_charged, 0);
    for (const filter of [{ query: 'Other' }, { region: 'UK' }, { date_posted: 'last-year' }, { page: 2 }]) {
        assert.equal((await lookup({ ...cached, ...filter }, charge, 1)).credits_charged, 1);
    }
    await lookup(target, charge, 1);
    assert.equal(reads, 8);
});

test('invalid managed pages are free, cache hits are never re-aged, and provider auth stays internal', async () => {
    const managed = fetchPage => createGoogleSearch({ env: { SCRAPE_CREATORS_API_KEY: 'fixture' }, fetchPage, notify: () => {} });
    for (const data of [{ success: false, results: [] }, { success: true, results: [{}] },
        { success: true, results: [], message: 'blocked' }, { success: true, results: [row], page: 2 }]) {
        await assert.rejects(managed(async () => data)(target, assert.fail, 1), { statusCode: 502 });
    }
    const auth = managed(async () => { throw Object.assign(Error('secret'), { response: { status: 403 } }); });
    await assert.rejects(auth(target, assert.fail, 1), { statusCode: 502 });
    let calls = 0;
    const lookup = managed(async () => ({ success: true, results: [row], cached: ++calls === 1 }));
    const q = { ...target, cache_max_age: '1d' };
    assert.equal((await lookup(q, assert.fail, 1)).credits_charged, 0);
    assert.equal((await lookup(q, charge, 1)).credits_charged, 1);
});

test('queue overload skips paid work', async () => {
    const stages = [];
    const lookup = createGoogleSearch({ ...options, notify: e => stages.push(e.stage),
        runLookup: async () => { throw new ProfileBusyError(); } });
    await assert.rejects(lookup(target, assert.fail, 1), ProfileBusyError);
    assert.deepEqual(stages, ['Queue']);
});

test('GET /v1/google/search HTTP responses, debit, safe validation, ledger and overload', async t => {
    const app = express(), logs = [], costs = [], alerts = [];
    const lookup = createGoogleSearch({ ...options, notify: e => alerts.push(e),
        fetchPage: async input => {
            if (input.page === 2) throw new ProfileBusyError();
            if (input.page === 3) throw Error('ScrapeCreators private secret');
            return { success: true, results: [row] };
        } });
    app.use('/v1', publicApiErrors, universalCacheMiddleware);
    app.get(endpoint, (req, res, next) => { req.user = { credits: Number(req.get('balance')) }; next(); },
        googleSearch({ lookup, chargeProfile: async (user, cost) => { costs.push(cost); return user.credits - cost; },
            logApiRequest: async (_, ...args) => logs.push(args) }));
    const server = app.listen(0, '127.0.0.1');
    t.after(() => server.close());
    await once(server, 'listening');
    const send = async (query, status, balance = 5) => {
        const res = await fetch('http://127.0.0.1:' + server.address().port + endpoint + '?' + query,
            { headers: { balance: String(balance) } });
        assert.equal(res.status, status);
        assert.equal(res.headers.get('cache-control'), 'private, no-store');
        if (status === 503) assert.equal(res.headers.get('retry-after'), '5');
        const body = await res.json();
        if (status !== 200) {
            assert.equal(body.credits_charged, 0);
            assert.doesNotMatch(body.error, /secret|scrapecreators|https:/i);
        }
        return body;
    };
    for (const q of ['', 'query=%20', 'query=a&query=b', 'query=a&region=USA', 'query=a&page=2x',
        'query=a&page=12', 'query=a&date_posted=today', 'query=a&cache_max_age=2d']) await send(q, 400);
    await send('query=private', 403, 0);
    const first = await send('query=private&cache_max_age=1d', 200);
    assert.deepEqual(first, { success: true, credits_charged: 1, credits_remaining: 4, results: [row] });
    const cached = await send('query=private&cache_max_age=1d', 200, 8);
    assert.equal(cached.credits_remaining, 8);
    assert.equal(cached.credits_charged, 0);
    await send('query=private&page=2', 503);
    await send('query=private&page=3', 502);
    assert.deepEqual(costs, [1]);
    assert.equal(logs.length, 13);
    assert.ok(logs.every(entry => entry[0] === endpoint));
    assert.doesNotMatch(JSON.stringify([logs, alerts]), /private|secret/);
});
