const test = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const { IncomingMessage, ServerResponse } = require('node:http');
const { companyPosts, postsTarget } = require('../linkedin/company-posts');
const { createCompanyPosts, endpoint } = require('./linkedin-company-posts');
const axios = require('axios');
const { publicApiErrors } = require('../utils/public-api-errors');
const { universalCacheMiddleware } = require('../../cacheMiddleware');
const { ProfileBusyError } = require('./instagram-capacity');

const env = { SCRAPE_CREATORS_API_KEY: 'fixture', PROXY_URL: 'primary', RAYOBYTE_PROXY_URL: 'backup' };
const target = postsTarget({ handle: '@Example' });
const post = id => ({ id, url: 'https://www.linkedin.com/posts/example_news-activity-' + id + '-abc',
    datePublished: '2026-12-21T15:06:26.469Z', text: 'News' });
const first = post('7540794820794105857');
const sample = { success: true, posts: [first], credits_charged: 5, debug: 'secret' };
const charge = cost => assert.equal(cost, 1);
const options = { env: { SCRAPE_CREATORS_API_KEY: 'fixture' }, notify: () => {} };

test('GET /v1/linkedin/company/posts uses Rayobyte for page one and managed pagination', async t => {
    const calls = [];
    assert.deepEqual(postsTarget({ url: 'https://ca.linkedin.com/company/Example/?tracking=secret' }), target);
    const next = post('7523125879728955392');
    t.mock.method(axios, 'get', async (url, config) => {
        assert.equal(url, 'https://api.scrapecreators.com' + endpoint);
        assert.deepEqual(config.params, { ...target, page: '2' });
        calls.push('managed');
        return { data: { ...sample, posts: [next] } };
    });
    const lookup = createCompanyPosts({ env, notify: () => {}, read: async (_, proxy) => {
        calls.push(proxy);
        return { posts: [{ ...first, id: undefined }] };
    } });
    const a = await lookup(target, charge, 1);
    const b = await lookup({ ...target, page: '2' }, charge, 1);
    assert.deepEqual(calls, ['backup', 'managed']);
    assert.deepEqual([...a.data.posts, ...b.data.posts].map(p => p.id), [first.id, next.id]);
    assert.equal(b.data.page, 2);
    assert.equal(a.data.posts[0].date_published, first.datePublished);
});

test('incomplete public results trigger fallback, cooldown and safe alerts, schools bypass proxies', async () => {
    const alerts = [];
    let reads = 0, paid = 0, now = 0;
    const lookup = createCompanyPosts({ env, now: () => now, notify: e => alerts.push(e),
        read: async () => { reads++; return { posts: [] }; },
        fetchPage: async () => { paid++; return sample; } });
    for (let i = 0; i < 4; i++) await lookup(target, charge, 1);
    assert.equal(reads, 3);
    assert.equal(paid, 4);
    assert.deepEqual(alerts.map(a => a.stage), ['Rayobyte']);
    assert.equal(alerts[0].params.platform, 'LinkedIn');
    now += 300001;
    await lookup(target, charge, 1);
    await lookup(postsTarget({ url: 'https://www.linkedin.com/school/example' }), charge, 1);
    assert.equal(reads, 4);
});

test('invalid pages cost zero and a successful empty last page is allowed', async () => {
    for (const patch of [{ success: false }, { posts: null }, { page: 2 }, { posts: [first, first] },
        { posts: [{ ...first, id: '2' }] }, { posts: [{ ...first, datePublished: null }] }]) {
        const lookup = createCompanyPosts({ ...options, fetchPage: async () => ({ ...sample, ...patch }) });
        await assert.rejects(lookup(target, assert.fail, 1), { statusCode: 502 });
    }
    const empty = createCompanyPosts({ ...options, fetchPage: async () => ({ success: true, posts: [] }) });
    assert.equal((await empty({ ...target, page: '7' }, charge, 1)).data.total_posts_returned, 0);
});

test('fresh by default, shared duplicates, failed debit and free provider hits', async () => {
    let calls = 0;
    const lookup = createCompanyPosts({ ...options, fetchPage: async () => ({ ...sample, cached: ++calls === 4 }) });
    await assert.rejects(lookup(target, () => { throw Error('debit'); }, 1), /debit/);
    const pair = await Promise.all([lookup(target, charge, 1), lookup(target, assert.fail, 1)]);
    assert.deepEqual(pair.map(r => r.credits_charged), [1, 0]);
    await lookup(target, charge, 1);
    assert.equal((await lookup(target, assert.fail, 1)).credits_charged, 0);
    assert.equal(calls, 4);
});

test('three upstream failures pause calls and alerts are grouped and sanitized', async () => {
    const alerts = [];
    let now = 1000, calls = 0;
    const lookup = createCompanyPosts({ ...options, now: () => now, notify: e => alerts.push(e), fetchPage: async () => {
        if (++calls <= 3) throw Object.assign(Error('secret'), { response: { status: 403 } });
        return sample;
    } });
    for (let n = 0; n < 4; n++) await assert.rejects(lookup(target, assert.fail, 1), { statusCode: 502 });
    assert.equal(calls, 3);
    assert.deepEqual(alerts.map(e => e.stage), ['ScrapeCreators', 'Endpoint']);
    assert.doesNotMatch(JSON.stringify(alerts), /example|secret|fixture/);
    now += 300001;
    await lookup(target, charge, 1);
});

test('GET /v1/linkedin/company/posts HTTP validation, low balance, overload, timeout and logging', async () => {
    const app = express(), costs = [], alerts = [], logs = [];
    let jobs = 0;
    const lookup = createCompanyPosts({ ...options, notify: a => alerts.push(a), runLookup: async task => {
        if (++jobs === 2) throw new ProfileBusyError();
        return task();
    }, fetchPage: async q => {
        if (q.url.endsWith('/timeout')) throw Object.assign(Error('ScrapeCreators secret'), { code: 'ERR_CANCELED' });
        return sample;
    } });
    app.use('/v1', publicApiErrors, universalCacheMiddleware);
    app.get(endpoint, (req, res, next) => { req.user = { credits: Number(req.get('balance')) }; next(); },
        companyPosts({ lookup, chargeProfile: async (user, cost) => { costs.push(cost); return user.credits - cost; },
            logApiRequest: async (_, ...args) => logs.push(args) }));
    // Exercise the Express stack without requiring a local TCP listener.
    async function send(params, status, balance = 1) {
        const req = new IncomingMessage(null);
        req.method = 'GET';
        req.url = endpoint + '?' + new URLSearchParams(params);
        req.headers.balance = String(balance);
        const res = new ServerResponse(req);
        const body = await new Promise((resolve, reject) => {
            res.end = resolve;
            app.handle(req, res, reject);
        });
        assert.equal(res.statusCode, status);
        assert.equal(res.getHeader('cache-control'), 'private, no-store');
        if (status === 503) assert.equal(res.getHeader('retry-after'), '5');
        const data = JSON.parse(body);
        assert.doesNotMatch(JSON.stringify(data), /secret|scrapecreators/i);
        assert.equal(data.credits_charged, status === 200 ? 1 : 0);
        return data;
    }
    for (const bad of [{}, { ...target, page: '0' }, { ...target, page: '8' }, { ...target, page: '2x' }, { handle: '@' }, { url: 'https://www.linkedin.com.evil.org/company/test' }, { handle: 'abc', cache_max_age: '1d' }]) {
        await send(bad, 400);
    }
    await send(target, 403, 0);
    assert.equal((await send(target, 200)).total_posts_returned, 1);
    await send(target, 503);
    await send({ handle: 'timeout' }, 504);
    assert.deepEqual(costs, [1]);
    assert.equal(logs.length, 11);
    assert.deepEqual(alerts.map(a => a.stage), ['Queue', 'ScrapeCreators', 'Endpoint']);
    assert.doesNotMatch(JSON.stringify([alerts, logs]), /secret|fixture|example/);
});
