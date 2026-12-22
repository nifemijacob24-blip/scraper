const test = require('node:test');
const assert = require('node:assert/strict');
const { once } = require('node:events');
const express = require('express');
const axios = require('axios');
const { endpoint, createFollowers } = require('./tiktok-followers');
const { followers, followerTarget } = require('../tiktok/followers');
const { ProfileBusyError } = require('./instagram-capacity');
const { publicApiErrors } = require('../utils/public-api-errors');
const { universalCacheMiddleware } = require('../../cacheMiddleware');

const env = { PROXY_URL: 'primary', RAYOBYTE_PROXY_URL: 'backup', SCRAPE_CREATORS_API_KEY: 'fixture' };
const target = followerTarget({ handle: 'coffee' });
const user = { uid: '7072812562194106370', unique_id: 'beans', follower_count: 0,
    avatar_medium: { url_list: ['https://example.org/avatar'] }, debug: 'secret' };
const page = { success: true, min_time: 12, followers: [user], credits_charged: 3, has_more: 1 };
const options = { env, fetchPage: assert.fail, notify: () => {} };
const charge = cost => assert.equal(cost, 1);

test('GET /v1/tiktok/user/followers skips configured proxies, groups alerts and pauses after failures', async t => {
    const calls = [], alerts = [];
    let now = 1;
    t.mock.method(axios, 'get', async url => {
        calls.push(url);
        if (now === 1) throw Error('secret');
        return { data: page };
    });
    const lookup = createFollowers({ env, now: () => now, notify: e => alerts.push(e) });
    for (let i = 0; i < 4; i++) await assert.rejects(lookup(target, assert.fail, 1), { statusCode: 502 });
    assert.deepEqual(calls, Array(3).fill('https://api.scrapecreators.com' + endpoint));
    assert.deepEqual(alerts.map(e => e.stage), ['ScrapeCreators', 'Endpoint']);
    assert.doesNotMatch(JSON.stringify(alerts), /coffee|fixture|secret/);
    now += 300001;
    assert.equal((await lookup(target, charge, 1)).data.min_time, 12);
});

test('min_time and large IDs survive pagination, trim and duplicate removal', async t => {
    const q = followerTarget({ user_id: '6659752019493208069', trim: 'true' });
    const next = { ...user, uid: '7072812562194106371' };
    let calls = 0;
    t.mock.method(axios, 'get', async (url, config) => {
        calls++;
        assert.equal(url, 'https://api.scrapecreators.com' + endpoint);
        assert.deepEqual(config.params, { ...q, min_time: calls === 1 ? undefined : '12' });
        return { data: calls === 1 ? { success: true, min_time: 12, followers: [user, user] } :
            { ...page, followers: [next], min_time: 8, has_more: false } };
    });
    const lookup = createFollowers({ env, notify: () => {} });
    const first = await lookup(q, charge, 1);
    assert.equal(first.data.has_more, true);
    const second = await lookup({ ...q, min_time: String(first.data.min_time) }, charge, 1);
    assert.equal(second.data.has_more, false);
    assert.deepEqual([...first.data.followers, ...second.data.followers].map(u => u.uid), [user.uid, next.uid]);
    assert.equal(calls, 2);
});

test('reject invalid pages, stalled min_time and provider authentication failures without billing', async () => {
    for (const raw of ['', page, { ...page, min_time: 5, followers: [] },
        { ...page, min_time: 5, followers: [{}] }, { ...page, min_time: 5, handle: 'other' }, { ...page, success: false }]) {
        const lookup = createFollowers({ ...options, fetchPage: async () => raw });
        await assert.rejects(lookup({ ...target, min_time: '12' }, assert.fail, 1), { statusCode: 502 });
    }
    const lookup = createFollowers({ ...options, fetchPage: async () => {
        throw Object.assign(Error('secret'), { response: { status: 403 } });
    } });
    await assert.rejects(lookup(target, assert.fail, 1), { statusCode: 502 });
    const empty = createFollowers({ ...options, fetchPage: async () =>
        ({ success: true, followers: [], total: 0, has_more: false }) });
    assert.deepEqual((await empty(target, charge, 1)).data.followers, []);
});

test('fresh only, duplicates share one debit, failed debit does not publish and free provider hits stay free', async () => {
    let reads = 0;
    const lookup = createFollowers({ ...options, fetchPage: async () => ({ ...page, cached: ++reads === 4 }) });
    await assert.rejects(lookup(target, () => { throw Error('debit'); }, 1), /debit/);
    const pair = await Promise.all([lookup(target, charge, 1), lookup(target, assert.fail, 2)]);
    assert.deepEqual(pair.map(r => r.credits_charged), [1, 0]);
    await lookup(target, charge, 1);
    assert.equal((await lookup(target, assert.fail, 1)).credits_charged, 0);
    assert.equal(reads, 4);
});

test('queue overload skips paid work', async () => {
    const stages = [];
    const lookup = createFollowers({ ...options, notify: e => stages.push(e.stage),
        runLookup: async () => { throw new ProfileBusyError(); } });
    await assert.rejects(lookup(target, assert.fail, 1), ProfileBusyError);
    assert.deepEqual(stages, ['Queue']);
});

test('GET /v1/tiktok/user/followers HTTP responses, debit, safe validation, ledger and overload', async t => {
    const app = express(), logs = [], costs = [], alerts = [];
    const lookup = createFollowers({ ...options, env: { SCRAPE_CREATORS_API_KEY: 'fixture' }, notify: e => alerts.push(e),
        fetchPage: async input => {
            if (input.min_time === '9') throw new ProfileBusyError();
            if (input.min_time === '8') throw Error('ScrapeCreators private secret');
            return page;
        } });
    app.use('/v1', publicApiErrors, universalCacheMiddleware);
    app.get(endpoint, (req, res, next) => { req.user = { credits: Number(req.get('balance')) }; next(); },
        followers({ lookup, chargeProfile: async (user, cost) => { costs.push(cost); return user.credits - cost; },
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
    for (const q of ['', 'handle=%20', 'handle=a&handle=b', 'user_id=abc', 'handle=a&trim=1',
        'handle=a&min_time=-1', 'handle=a&cache_max_age=1d', 'handle=a&cache_max_age=2d']) await send(q, 400);
    await send('handle=private', 403, 0);
    const first = await send('handle=private', 200);
    assert.equal(first.credits_charged, 1);
    assert.equal(first.credits_remaining, 4);
    assert.equal(first.followers[0].follower_count, 0);
    assert.equal(first.min_time, 12);
    assert.equal(first.followers[0].uid, user.uid);
    assert.doesNotMatch(JSON.stringify(first), /secret/);
    const second = await send('handle=private&trim=true', 200, 8);
    assert.equal(second.credits_remaining, 7);
    assert.equal(second.followers[0].unique_id, 'beans');
    await send('handle=private&min_time=9', 503);
    await send('handle=private&min_time=8', 502);
    assert.deepEqual(costs, [1, 1]);
    assert.equal(logs.length, 13);
    assert.ok(logs.every(entry => entry[0] === endpoint));
    assert.doesNotMatch(JSON.stringify([logs, alerts]), /private|secret/);
});
