const test = require('node:test');
const assert = require('node:assert/strict');
const { once } = require('node:events');
const express = require('express');
const axios = require('axios');
const { endpoint, createUserSearch } = require('./tiktok-users');
const { userSearch, searchTarget } = require('../tiktok/users');
const { ProfileBusyError } = require('./instagram-capacity');
const { publicApiErrors } = require('../utils/public-api-errors');
const { universalCacheMiddleware } = require('../../cacheMiddleware');

const env = { PROXY_URL: 'primary', RAYOBYTE_PROXY_URL: 'backup', SCRAPE_CREATORS_API_KEY: 'fixture' };
const target = searchTarget({ query: 'coffee' });
const user = { uid: '7072812562194106370', unique_id: 'beans', follower_count: 0,
    avatar_medium: { url_list: ['https://example.org/avatar'] }, debug: 'secret' };
const page = { success: true, cursor: 12, user_list: [{ user_info: user }], has_more: 1 };
const options = { env, fetchPage: assert.fail, notify: () => {} };
const charge = cost => assert.equal(cost, 1);

test('GET /v1/tiktok/search/users skips configured proxies, groups alerts and pauses after failures', async t => {
    const calls = [], alerts = [];
    let now = 1;
    t.mock.method(axios, 'get', async url => {
        calls.push(url);
        if (now === 1) throw Error('secret');
        return { data: page };
    });
    const lookup = createUserSearch({ env, now: () => now, notify: e => alerts.push(e) });
    for (let i = 0; i < 4; i++) await assert.rejects(lookup(target, assert.fail, 1), { statusCode: 502 });
    assert.deepEqual(calls, Array(3).fill('https://api.scrapecreators.com' + endpoint));
    assert.deepEqual(alerts.map(e => e.stage), ['ScrapeCreators', 'Endpoint']);
    assert.doesNotMatch(JSON.stringify(alerts), /coffee|fixture|secret/);
    now += 300001;
    assert.equal((await lookup(target, charge, 1)).data.cursor, 12);
});

test('opaque cursor and trim are forwarded and duplicate accounts collapsed', async t => {
    const q = searchTarget({ query: 'coffee', cursor: 'abc+/=', trim: 'true' });
    let calls = 0;
    t.mock.method(axios, 'get', async (url, config) => {
        calls++;
        assert.equal(url, 'https://api.scrapecreators.com' + endpoint);
        assert.deepEqual(config.params, q);
        return { data: { success: true, users: [user, user], cursor: null, credits_charged: 7 } };
    });
    const lookup = createUserSearch({ env, notify: () => {} });
    for (let i = 0; i < 2; i++) {
        const result = await lookup(q, charge, 1);
        assert.equal(result.data.has_more, false);
        assert.deepEqual(result.data.users.map(u => u.uid), [user.uid]);
    }
    assert.equal(calls, 2);
});

test('invalid pages, stalled cursors, partial users and upstream authentication failures cost zero', async () => {
    for (const raw of ['', { ...page, cursor: 'same' }, { ...page, user_list: [] },
        { ...page, user_list: [{}] }, { ...page, query: 'other' }, { ...page, success: false }]) {
        const lookup = createUserSearch({ ...options, fetchPage: async () => raw });
        await assert.rejects(lookup({ ...target, cursor: 'same' }, assert.fail, 1), { statusCode: 502 });
    }
    const lookup = createUserSearch({ ...options, fetchPage: async () => {
        throw Object.assign(Error('secret'), { response: { status: 403 } });
    } });
    await assert.rejects(lookup(target, assert.fail, 1), { statusCode: 502 });
});

test('fresh only, duplicates share one debit, failed debit does not publish and free provider hits stay free', async () => {
    let reads = 0;
    const lookup = createUserSearch({ ...options, fetchPage: async () => ({ ...page, cached: ++reads === 4 }) });
    await assert.rejects(lookup(target, () => { throw Error('debit'); }, 1), /debit/);
    const pair = await Promise.all([lookup(target, charge, 1), lookup(target, assert.fail, 2)]);
    assert.deepEqual(pair.map(r => r.credits_charged), [1, 0]);
    await lookup(target, charge, 1);
    assert.equal((await lookup(target, assert.fail, 1)).credits_charged, 0);
    assert.equal(reads, 4);
});

test('queue overload skips paid work', async () => {
    const stages = [];
    const lookup = createUserSearch({ ...options, notify: e => stages.push(e.stage),
        runLookup: async () => { throw new ProfileBusyError(); } });
    await assert.rejects(lookup(target, assert.fail, 1), ProfileBusyError);
    assert.deepEqual(stages, ['Queue']);
});

test('GET /v1/tiktok/search/users HTTP responses, debit, safe validation, ledger and overload', async t => {
    const app = express(), logs = [], costs = [], alerts = [];
    const lookup = createUserSearch({ ...options, env: { SCRAPE_CREATORS_API_KEY: 'fixture' }, notify: e => alerts.push(e),
        fetchPage: async input => {
            if (input.cursor === 'busy') throw new ProfileBusyError();
            if (input.cursor === 'broken') throw Error('ScrapeCreators private secret');
            return input.trim === 'true' ? { success: true, users: [user], cursor: null } : page;
        } });
    app.use('/v1', publicApiErrors, universalCacheMiddleware);
    app.get(endpoint, (req, res, next) => { req.user = { credits: Number(req.get('balance')) }; next(); },
        userSearch({ lookup, chargeProfile: async (user, cost) => { costs.push(cost); return user.credits - cost; },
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
    for (const q of ['', 'query=%20', 'query=a&query=b', 'query=a&cursor=', 'query=a&trim=1',
        'query=a&cursor=1&cursor=2', 'query=a&cache_max_age=1d', 'query=a&cache_max_age=2d']) await send(q, 400);
    await send('query=private', 403, 0);
    const first = await send('query=private', 200);
    assert.equal(first.credits_charged, 1);
    assert.equal(first.credits_remaining, 4);
    assert.equal(first.users[0].follower_count, 0);
    assert.equal(first.users[0].total_likes, null);
    assert.equal(first.users[0].uid, user.uid);
    assert.doesNotMatch(JSON.stringify(first), /secret/);
    const second = await send('query=private&trim=true', 200, 8);
    assert.equal(second.credits_remaining, 7);
    assert.equal(second.users[0].handle, 'beans');
    assert.equal(second.users[0].is_private, null);
    await send('query=private&cursor=busy', 503);
    await send('query=private&cursor=broken', 502);
    assert.deepEqual(costs, [1, 1]);
    assert.equal(logs.length, 13);
    assert.ok(logs.every(entry => entry[0] === endpoint));
    assert.doesNotMatch(JSON.stringify([logs, alerts]), /private|secret/);
});
