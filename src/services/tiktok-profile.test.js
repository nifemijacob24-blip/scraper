const test = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const { IncomingMessage, ServerResponse } = require('node:http');
const { profile, profileTarget } = require('../tiktok/profile');
const { createProfile, endpoint } = require('./tiktok-profile');
const axios = require('axios');
const { publicApiErrors } = require('../utils/public-api-errors');
const { universalCacheMiddleware } = require('../../cacheMiddleware');
const { ProfileBusyError } = require('./instagram-capacity');

const { parseProfile } = require('../scrapers/tiktok-profile');
const env = { RAYOBYTE_PROXY_URL: 'http://primary.test', PROXY_URL: 'http://backup.test', SCRAPE_CREATORS_API_KEY: 'fixture' };
const target = profileTarget({ handle: ' @Example ' });
const user = { id: '6659752019493208069', uniqueId: 'Example', nickname: 'Example', signature: 'Bio', privateAccount: false };
const stats = { followingCount: 0, followerCount: 11, heartCount: 33 };
const sample = { success: true, user, stats, credits_charged: 7, credits_remaining: 9999, debug: 'secret' };
const charge = cost => assert.equal(cost, 1);
const options = { env, notify: () => {} };

test('GET /v1/tiktok/profile accepts the public creator without a video total and skips paid lookup', async t => {
    const calls = [];
    const state = { source: { data: { '/embed/@example': { isError: false, videoList: [{}, {}],
        userInfo: { ...user, ...stats, code: 200, avatarThumbUrl: 'avatar', debug: 'secret' } } } } };
    t.mock.method(axios, 'get', async (url, config) => {
        calls.push(url);
        assert.equal(config.maxRedirects, 0);
        assert.equal(config.proxy, false);
        assert.ok(config.signal && config.httpsAgent);
        return { headers: { 'content-type': 'text/html; charset=utf-8' },
            data: '<script id="__FRONTITY_CONNECT_STATE__">' + JSON.stringify(state) + '</script>' };
    });
    const result = await createProfile(options)(target, charge, 1);
    assert.deepEqual(calls, ['https://www.tiktok.com/embed/@example']);
    assert.equal(result.credits_charged, 1);
    assert.deepEqual(result.data.stats, { ...stats, heart: 33, videoCount: null });
    assert.equal(result.data.user.avatarThumb, 'avatar');
    assert.equal(result.data.user.id, user.id);
    assert.equal(result.data.cached, false);
    assert.doesNotMatch(JSON.stringify(result), /secret/);
});

test('reject challenge pages, partial counts and conflicting identities, stop on private profiles', async () => {
    const state = { __DEFAULT_SCOPE__: { 'webapp.user-detail': { statusCode: 0, userInfo: sample } } };
    const html = '<script id="__UNIVERSAL_DATA_FOR_REHYDRATION__">' + JSON.stringify(state) + '</script>';
    assert.deepEqual(parseProfile(html, 'example'), sample);
    assert.throws(() => parseProfile('<title>Security check</title>' + html, 'example'));
    assert.throws(() => parseProfile('<html></html>', 'example'));
    for (const patch of [{ stats: { ...stats, followingCount: null } }, { stats: { ...stats, videoCount: -1 } },
        { user: { ...user, uniqueId: 'other' } }, { user: { ...user, id: '123' } }]) {
        const read = async () => ({ ...sample, ...patch });
        const lookup = createProfile({ ...options, read, fetchPage: read });
        await assert.rejects(lookup({ ...target, user_id: user.id }, assert.fail, 1), { statusCode: 502 });
    }
    let calls = 0;
    const lookup = createProfile({ ...options, read: async () => {
        calls++;
        return { ...sample, user: { ...user, privateAccount: true } };
    }, fetchPage: assert.fail });
    await assert.rejects(lookup(target, assert.fail, 1), { statusCode: 404 });
    assert.equal(calls, 1);
});

test('proxy failures cool down independently and warnings are grouped even when fallback succeeds', async () => {
    let now = 1000;
    const calls = [], alerts = [];
    const lookup = createProfile({ env, now: () => now, notify: e => alerts.push(e), read: async (_, proxy) => {
        calls.push(proxy);
        if (proxy === env.RAYOBYTE_PROXY_URL) throw Error('secret');
        return sample;
    }, fetchPage: assert.fail });
    for (let i = 0; i < 4; i++) await lookup(target, charge, 1);
    assert.deepEqual(calls, [...Array(3).fill([env.RAYOBYTE_PROXY_URL, env.PROXY_URL]).flat(), env.PROXY_URL]);
    assert.deepEqual(alerts.map(a => a.stage), ['Rayobyte']);
    assert.doesNotMatch(JSON.stringify(alerts), /secret|fixture|example|primary.test/);
    now += 300001;
    await lookup(target, charge, 1);
    assert.deepEqual(calls.slice(-2), [env.RAYOBYTE_PROXY_URL, env.PROXY_URL]);
});

test('managed fallback follows both invalid public responses, ID-only requests go directly there', async t => {
    const calls = [];
    t.mock.method(axios, 'get', async (url, config) => {
        assert.equal(url, 'https://api.scrapecreators.com' + endpoint);
        calls.push(JSON.parse(JSON.stringify(config.params)));
        const cached = !!config.params.cache_max_age;
        return { data: { ...sample, stats: { ...stats, videoCount: 0 }, cached } };
    });
    const lookup = createProfile({ ...options, read: async (_, proxy) => { calls.push(proxy); return {}; } });
    const fresh = await lookup(target, charge, 1);
    assert.equal(fresh.data.stats.videoCount, 0);
    assert.equal(fresh.credits_charged, 1);
    assert.doesNotMatch(JSON.stringify(fresh), /secret|9999/);
    const idOnly = profileTarget({ user_id: user.id, cache_max_age: '3d' });
    for (let i = 0; i < 2; i++) assert.equal((await lookup(idOnly, assert.fail, 1)).credits_charged, 0);
    assert.deepEqual(calls, [env.RAYOBYTE_PROXY_URL, env.PROXY_URL, { handle: 'example' },
        { user_id: user.id, cache_max_age: '3d' }, { user_id: user.id, cache_max_age: '3d' }]);
});

test('fresh by default, isolated opt-in cache, shared duplicates and failed debits', async () => {
    let calls = 0;
    const lookup = createProfile({ ...options, read: async () => { calls++; return sample; }, fetchPage: assert.fail });
    const optIn = { ...target, cache_max_age: '1d' };
    await lookup(target, charge, 1);
    await assert.rejects(lookup(optIn, () => { throw Error('debit'); }, 1), /debit/);
    const pair = await Promise.all([lookup(optIn, charge, 1), lookup(optIn, assert.fail, 1), lookup(target, charge, 1)]);
    assert.deepEqual(pair.map(r => r.credits_charged), [1, 0, 1]);
    assert.equal((await lookup(optIn, assert.fail, 1)).data.cached, true);
    await lookup(target, charge, 1);
    await lookup({ ...optIn, user_id: user.id }, charge, 1);
    assert.equal(calls, 6);
});

test('GET /v1/tiktok/profile HTTP validation, low balance, overload, timeout and logging', async () => {
    const app = express(), costs = [], alerts = [], logs = [];
    let jobs = 0;
    const lookup = createProfile({ ...options, read: async () => null, notify: a => alerts.push(a), runLookup: async task => {
        if (++jobs === 2) throw new ProfileBusyError();
        return task();
    }, fetchPage: async q => {
        if (q.handle === 'timeout') throw Object.assign(Error('ScrapeCreators secret'), { code: 'ERR_CANCELED' });
        return sample;
    } });
    app.use('/v1', publicApiErrors, universalCacheMiddleware);
    app.get(endpoint, (req, res, next) => { req.user = { credits: Number(req.get('balance')) }; next(); },
        profile({ lookup, chargeProfile: async (user, cost) => { costs.push(cost); return user.credits - cost; },
            logApiRequest: async (_, ...args) => logs.push(args) }));
    // Exercise the Express stack without requiring a local TCP listener.
    async function send(params, status, balance = 1, cost = status === 200 ? 1 : 0) {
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
        assert.equal(data.credits_charged, cost);
        return data;
    }
    for (const bad of [{}, { handle: '@' }, { handle: 'a/b' }, { user_id: '1.5' }, { handle: 'abc', cache_max_age: '2d' }]) {
        await send(bad, 400);
    }
    const query = { handle: '@example', cache_max_age: '1d' };
    await send(query, 403, 0);
    const fresh = await send(query, 200);
    assert.equal(fresh.credits_remaining, 0);
    assert.equal(fresh.stats.videoCount, null);
    assert.equal((await send(query, 200, 7, 0)).credits_remaining, 7);
    await send({ handle: 'example' }, 503);
    await send({ handle: 'timeout' }, 504);
    assert.deepEqual(costs, [1]);
    assert.equal(logs.length, 10);
    assert.deepEqual(alerts.map(a => a.stage), ['Rayobyte', 'Decodo', 'Queue', 'ScrapeCreators', 'Endpoint']);
    assert.doesNotMatch(JSON.stringify([alerts, logs]), /secret|fixture|example/);
});
