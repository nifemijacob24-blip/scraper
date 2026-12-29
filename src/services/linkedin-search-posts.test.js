const test = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const { IncomingMessage, ServerResponse } = require('node:http');
const { searchPosts, searchTarget } = require('../linkedin/search-posts');
const { createSearchPosts, endpoint } = require('./linkedin-search-posts');
const axios = require('axios');
const { publicApiErrors } = require('../utils/public-api-errors');
const { universalCacheMiddleware } = require('../../cacheMiddleware');
const { ProfileBusyError } = require('./instagram-capacity');

const env = { SCRAPE_CREATORS_API_KEY: 'fixture', PROXY_URL: 'primary', RAYOBYTE_PROXY_URL: 'backup' };
const target = { query: 'example' };
const item = { url: 'https://www.linkedin.com/posts/example-activity-7540794820794105857-abc',
    description: 'News', likeCount: 0, author: { name: 'Demo' } };
const sample = { success: true, query: 'example', posts: [item], credits_charged: 5, debug: 'secret' };
const charge = cost => assert.equal(cost, 1);
const options = { env, notify: () => {} };

test('GET /v1/linkedin/search/posts bypasses proxies, forwards filters and keeps cursor 11 accessible', async t => {
    let calls = 0;
    t.mock.method(axios, 'get', async (url, config) => {
        assert.equal(url, 'https://api.scrapecreators.com' + endpoint);
        assert.deepEqual(config.params, { query: 'example', date_posted: 'last-week', trim: 'true', cursor: calls ? '11' : '10' });
        assert.equal(config.httpsAgent, undefined);
        return { data: ++calls === 1 ? { ...sample, cursor: '11' } :
            { ...sample, cursor: '12', posts: [{ ...item, url: item.url.replace('5857', '5858') }] } };
    });
    const lookup = createSearchPosts(options);
    const q = searchTarget({ query: ' example ', date_posted: 'last-week', cursor: '10', trim: 'true' });
    const first = await lookup(q, charge, 1);
    const last = await lookup({ ...q, cursor: first.data.cursor }, charge, 1);
    assert.equal(first.data.has_more, true);
    assert.equal(last.data.has_more, false);
    assert.notEqual(first.data.posts[0].url, last.data.posts[0].url);
    assert.deepEqual(first.data.posts[0].stats, { likes: 0, comments: null });
    assert.equal(first.data.posts[0].author.followers, null);
    assert.equal(searchTarget({ ...target, trim: 'false' }).trim, 'false');
});

test('rejects invalid identity, partial results, duplicate data and stalled pagination', async () => {
    for (const patch of [{ query: 'other' }, { posts: null }, { posts: [item, item] }, { cursor: '2' },
        { posts: [{ ...item, url: 'https://evil.test/posts/test' }] }, { posts: [], cursor: '3' }]) {
        const lookup = createSearchPosts({ ...options, fetchPage: async () => ({ ...sample, ...patch }) });
        await assert.rejects(lookup({ ...target, cursor: '2' }, assert.fail, 1), { statusCode: 502 });
    }
    const lookup = createSearchPosts({ ...options, fetchPage: async () => ({ ...sample, posts: [] }) });
    assert.deepEqual((await lookup(target, charge, 1)).data.posts, []);
});

test('fresh by default, shared duplicates, failed debit and free provider hits', async () => {
    let calls = 0;
    const lookup = createSearchPosts({ ...options, fetchPage: async () => ({ ...sample, cached: ++calls === 4 }) });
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
    const lookup = createSearchPosts({ ...options, now: () => now, notify: e => alerts.push(e), fetchPage: async () => {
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

test('GET /v1/linkedin/search/posts HTTP validation, low balance, overload, timeout and logging', async () => {
    const app = express(), costs = [], alerts = [], logs = [];
    let jobs = 0;
    const lookup = createSearchPosts({ ...options, notify: a => alerts.push(a), runLookup: async task => {
        if (++jobs === 2) throw new ProfileBusyError();
        return task();
    }, fetchPage: async q => {
        if (q.query === 'timeout') throw Object.assign(Error('ScrapeCreators secret'), { code: 'ERR_CANCELED' });
        return sample;
    } });
    app.use('/v1', publicApiErrors, universalCacheMiddleware);
    app.get(endpoint, (req, res, next) => { req.user = { credits: Number(req.get('balance')) }; next(); },
        searchPosts({ lookup, chargeProfile: async (user, cost) => { costs.push(cost); return user.credits - cost; },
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
    for (const bad of [{}, { query: ' ' }, { ...target, cursor: '12' }, { ...target, cursor: '2x' },
        { ...target, trim: '1' }, { ...target, date_posted: 'yesterday' }, { ...target, cache_max_age: '1d' }]) {
        await send(bad, 400);
    }
    await send(target, 403, 0);
    assert.equal((await send(target, 200)).posts.length, 1);
    await send(target, 503);
    await send({ query: 'timeout' }, 504);
    assert.deepEqual(costs, [1]);
    assert.equal(logs.length, 11);
    assert.deepEqual(alerts.map(a => a.stage), ['Queue', 'ScrapeCreators', 'Endpoint']);
    assert.doesNotMatch(JSON.stringify([alerts, logs]), /secret|fixture|example/);
});
