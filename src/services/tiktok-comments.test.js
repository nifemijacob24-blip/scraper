const test = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const { IncomingMessage, ServerResponse } = require('node:http');
const { comments, commentTarget } = require('../tiktok/comments');
const { createComments, endpoint } = require('./tiktok-comments');
const axios = require('axios');
const { publicApiErrors } = require('../utils/public-api-errors');
const { universalCacheMiddleware } = require('../../cacheMiddleware');
const { ProfileBusyError } = require('./instagram-capacity');

const env = { PROXY_URL: 'primary', RAYOBYTE_PROXY_URL: 'ignored', SCRAPE_CREATORS_API_KEY: 'fixture' };
const url = 'https://www.tiktok.com/@scout/video/6718335390845095173';
const target = commentTarget({ url });
const comment = { cid: '7718335390845095173', aweme_id: target.id, text: 'sample', digg_count: 0,
    create_time: 1234567890, user: { uid: '123', unique_id: 'abc', debug: 'secret' } };
const page = { success: true, status_code: 0, comments: [comment, comment], cursor: 20, total: 64, has_more: 1 };
const options = { env, notify: () => {}, fetchPage: assert.fail };
const charge = cost => assert.equal(cost, 1);

test('GET /v1/tiktok/video/comments uses ScrapeCreators, merges duplicates, stays fresh and waits for debit', async () => {
    let calls = 0;
    const lookup = createComments({ ...options, fetchPage: async () => {
        calls++;
        return page;
    } });
    await assert.rejects(lookup(target, () => { throw Error('debit'); }, 1), /debit/);
    const pair = await Promise.all([lookup(target, charge, 1), lookup(target, assert.fail, 1)]);
    assert.deepEqual(pair.map(r => r.credits_charged), [1, 0]);
    assert.equal(pair[0].data.comments.length, 1);
    await lookup(target, charge, 1);
    assert.equal(calls, 3);
});

test('only ScrapeCreators receives each page with a ten-second timeout', async t => {
    const calls = [];
    const timeout = AbortSignal.timeout.bind(AbortSignal);
    t.mock.method(AbortSignal, 'timeout', ms => {
        assert.equal(ms, 10000);
        return timeout(ms);
    });
    t.mock.method(axios, 'get', async (address, config) => {
        assert.equal(address, 'https://api.scrapecreators.com' + endpoint);
        assert.equal(config.params.url, url);
        calls.push(config.params.cursor);
        return { data: { ...page, cursor: calls.length * 20 } };
    });
    const lookup = createComments({ env, notify: () => {} });
    for (const cursor of ['0', '20', '40']) await lookup({ ...target, cursor }, charge, 1);
    assert.deepEqual(calls, [undefined, '20', '40']);
    assert.equal(AbortSignal.timeout.mock.callCount(), 3);
});

test('failed pagination is free and provider cache hits are free', async () => {
    const lookup = createComments({ ...options, fetchPage: async () => page });
    await assert.rejects(lookup({ ...target, cursor: '20' }, assert.fail, 1), { statusCode: 502 });
    const cached = createComments({ ...options, env: { SCRAPE_CREATORS_API_KEY: 'fixture' },
        fetchPage: async () => ({ success: true, cached: true, ...page }) });
    assert.equal((await cached(target, assert.fail, 1)).credits_charged, 0);
    const timeout = createComments({ ...options, fetchPage: async () => {
        throw Object.assign(Error('timeout'), { code: 'ERR_CANCELED' });
    } });
    await assert.rejects(timeout(target, assert.fail, 1), { statusCode: 504 });
});

test('GET /v1/tiktok/video/comments validates inputs, sanitizes failures and never pays for queue overload', async () => {
    const app = express(), costs = [], alerts = [], logs = [];
    let paid = 0, jobs = 0;
    const lookup = createComments({ env, notify: a => alerts.push(a), runLookup: async task => {
        if (++jobs === 2) throw new ProfileBusyError();
        return task();
    }, fetchPage: async input => {
        paid++;
        if (input.cursor === '40') throw Error('ScrapeCreators secret');
        return page;
    } });
    app.use('/v1', publicApiErrors, universalCacheMiddleware);
    app.get(endpoint, (req, res, next) => { req.user = { credits: Number(req.get('balance')) }; next(); },
        comments({ lookup, chargeProfile: async (user, cost) => { costs.push(cost); return user.credits - cost; },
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
    for (const bad of [{}, { url: 'https://example.com' }, { url, cursor: '-1' },
        { url, trim: 'yes' }, { url, cache_max_age: '1d' }]) await send(bad, 400);
    await send({ url }, 403, 0);
    assert.equal((await send({ url, trim: 'true' }, 200)).credits_remaining, 0);
    await send({ url, cursor: '20' }, 503);
    assert.equal(paid, 1);
    await send({ url, cursor: '40' }, 502);
    assert.equal(paid, 2);
    assert.deepEqual(costs, [1]);
    assert.equal(logs.length, 9);
    assert.deepEqual(alerts.map(a => a.stage), ['Queue', 'ScrapeCreators', 'Endpoint']);
    assert.doesNotMatch(JSON.stringify([alerts, logs]), /secret|scout|fixture/);
});
