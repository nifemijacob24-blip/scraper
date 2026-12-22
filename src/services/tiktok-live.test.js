const test = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const { IncomingMessage, ServerResponse } = require('node:http');
const { live, liveTarget } = require('../tiktok/live');
const { createLive, endpoint } = require('./tiktok-live');
const axios = require('axios');
const { publicApiErrors } = require('../utils/public-api-errors');
const { universalCacheMiddleware } = require('../../cacheMiddleware');
const { ProfileBusyError } = require('./instagram-capacity');

const { readLive, readLiveHttp } = require('../scrapers/tiktok-live');
const env = { PROXY_URL: 'primary', RAYOBYTE_PROXY_URL: 'backup', SCRAPE_CREATORS_API_KEY: 'fixture' };
const target = liveTarget({ handle: ' @Example ' });
const user = { uniqueId: 'example', id: '1234567890123456789', roomId: '5567890123456789012', status: 2 };
const room = { title: 'Title', status: 2, startTime: 123, liveRoomStats: { userCount: 0 } };
const page = { LiveRoom: { liveRoomUserInfo: { user, stats: { followerCount: 14 }, liveRoom: room } } };
const managed = { success: true, is_live: true, liveRoomUserInfo: user, liveRoom: room, credits_charged: 7 };
const charge = n => assert.equal(n, 1);
const options = { env, read: async () => page, fetchPage: assert.fail, notify: () => {} };

test('HTTP reads embedded live data without loading playback or launching a browser', async t => {
    let calls = 0;
    t.mock.method(axios, 'get', async (url, config) => {
        calls++;
        assert.equal(url, 'https://www.tiktok.com/@example/live');
        assert.equal(config.proxy, false);
        assert.equal(config.maxRedirects, 0);
        assert.ok(config.httpsAgent && config.signal && config.maxContentLength);
        return { status: 200, headers: { 'content-type': 'text/html; charset=utf-8' },
            data: '<script id="SIGI_STATE">' + JSON.stringify(page) + '</script>' };
    });
    const lookup = createLive({ env: { PROXY_URL: 'http://proxy.test' }, notify: () => {}, runBrowser: assert.fail });
    const result = await lookup(target, charge, 1);
    assert.equal(result.data.liveRoom.status, 2);
    assert.equal(calls, 1);
});

test('try both HTTP providers first and render only a recognized shell, never a redirect', async t => {
    const calls = [];
    t.mock.method(axios, 'get', async () => {
        calls.push('http');
        return { status: calls.length === 1 ? 302 : 200, headers: { 'content-type': 'text/html' },
            data: '<script id="SIGI_STATE">{"LiveRoom":{}}</script>' };
    });
    const lookup = createLive({ ...options, env: { PROXY_URL: 'http://first.test', RAYOBYTE_PROXY_URL: 'http://second.test' },
        read: readLiveHttp, browser: async (_, proxy) => { calls.push(proxy); return page; } });
    await lookup(target, charge, 1);
    assert.deepEqual(calls, ['http', 'http', 'http://second.test']);
});

test('HTTP backup success avoids rendering, browser overload never invokes managed service', async () => {
    const lookup = createLive({ ...options, read: async (_, proxy) => proxy === 'primary' ? null : page,
        runBrowser: assert.fail });
    await lookup(target, charge, 1);
    const busy = createLive({ ...options, read: async () => null, runBrowser: async () => { throw new ProfileBusyError(); } });
    await assert.rejects(busy(target, assert.fail, 1), ProfileBusyError);
});

test('GET /v1/tiktok/user/live is fresh, shares concurrent work and bills only validated results', async () => {
    let reads = 0;
    const lookup = createLive({ ...options, read: async (_, proxy) => {
        assert.equal(proxy, 'primary');
        reads++;
        return page;
    } });
    await assert.rejects(lookup(target, () => { throw Error('debit'); }, 1), /debit/);
    const pair = await Promise.all([lookup(target, charge, 1), lookup(target, assert.fail, 1)]);
    assert.deepEqual(pair.map(x => x.credits_charged), [1, 0]);
    assert.equal(pair[0].data.liveRoomUserInfo.followerCount, 14);
    await lookup(target, charge, 1);
    assert.equal(reads, 3);
});

test('Decodo then Rayobyte then managed, independent cooldowns and sanitized alerts', async t => {
    let now = 1;
    const calls = [], alerts = [];
    t.mock.method(axios, 'get', async (url, config) => {
        calls.push('paid');
        assert.equal(url, 'https://api.scrapecreators.com' + endpoint);
        assert.deepEqual(config.params, { handle: 'example' });
        return { data: managed };
    });
    const lookup = createLive({ env, now: () => now, notify: event => alerts.push(event),
        read: async (_, proxy) => {
            calls.push(proxy);
            if (now > 300000) return page;
            if (proxy === 'primary') throw Error('fixture secret');
            return { LiveRoom: { liveRoomUserInfo: { user: { ...user, uniqueId: 'other' }, liveRoom: room } } };
        } });
    for (let i = 0; i < 4; i++) await lookup(target, charge, 1);
    assert.deepEqual(calls, [...Array(3).fill(['primary', 'backup', 'paid']).flat(), 'paid']);
    assert.deepEqual(alerts.map(e => e.stage), ['Decodo', 'Rayobyte']);
    assert.doesNotMatch(JSON.stringify(alerts), /fixture|secret|example/);
    now += 300001;
    await lookup(target, charge, 1);
    assert.equal(calls.at(-1), 'primary');
});

test('explicit ended room stops at backup, private rooms stop immediately and incomplete results stay free', async () => {
    const reads = [];
    const lookup = createLive({ ...options, read: async (_, proxy) => {
        reads.push(proxy);
        return proxy === 'primary' ? {} : { LiveRoom: { liveRoomUserInfo: {
            user: { ...user, status: 4 }, liveRoom: { status: 4 } } } };
    } });
    assert.equal((await lookup(target, charge, 1)).data.liveRoom.status, 4);
    assert.deepEqual(reads, ['primary', 'backup']);
    const gated = createLive({ ...options, read: async () => ({ LiveRoom: { showLiveGate: true } }) });
    await assert.rejects(gated(target, assert.fail, 1), { statusCode: 404 });
    const empty = createLive({ ...options, read: async () => ({}), fetchPage: async () => ({ success: true }) });
    await assert.rejects(empty(target, assert.fail, 1), { statusCode: 502 });
    const cached = createLive({ ...options, env: { SCRAPE_CREATORS_API_KEY: 'fixture' },
        fetchPage: async () => ({ ...managed, cached: true }) });
    assert.equal((await cached(target, assert.fail, 1)).credits_charged, 0);
});

test('browser resources close after navigation failure', async () => {
    let closed = false;
    await assert.rejects(readLive(target, 'http://proxy.test', { launch: async () => ({
        newPage: async () => { throw Error('failed'); }, close: async () => { closed = true; }
    }) }));
    assert.ok(closed);
});

test('GET /v1/tiktok/user/live HTTP validation, balance, queue overload, timeouts and ledger', async () => {
    const app = express(), costs = [], alerts = [], logs = [];
    let jobs = 0, paid = 0;
    const lookup = createLive({ env, notify: a => alerts.push(a), runLookup: async task => {
        if (++jobs === 2) throw new ProfileBusyError();
        return task();
    }, read: async ({ handle }) => handle === 'example' ? page : {},
    fetchPage: async () => { paid++; throw Object.assign(Error('ScrapeCreators secret'), { code: 'ERR_CANCELED' }); } });
    app.use('/v1', publicApiErrors, universalCacheMiddleware);
    app.get(endpoint, (req, res, next) => { req.user = { credits: Number(req.get('balance')) }; next(); },
        live({ lookup, chargeProfile: async (user, cost) => { costs.push(cost); return user.credits - cost; },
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
    for (const bad of [{}, { handle: '@' }, { handle: 'a/b' }, { handle: 'example', cache_max_age: '1d' }]) {
        await send(bad, 400);
    }
    await send(target, 403, 0);
    assert.equal((await send(target, 200)).liveRoom.status, 2);
    await send(target, 503);
    assert.equal(paid, 0);
    await send({ handle: 'missing' }, 504);
    assert.equal(paid, 1);
    assert.deepEqual(costs, [1]);
    assert.equal(logs.length, 8);
    assert.deepEqual(alerts.map(a => a.stage), ['Queue', 'Decodo', 'Rayobyte', 'ScrapeCreators', 'Endpoint']);
    assert.doesNotMatch(JSON.stringify([alerts, logs]), /secret|example|fixture/);
});
