const test = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const { IncomingMessage, ServerResponse } = require('node:http');
const { profileReels, reelsTarget } = require('../facebook/profile-reels');
const { createProfileReels, endpoint } = require('./facebook-profile-reels');
const { publicApiErrors } = require('../utils/public-api-errors');
const { universalCacheMiddleware } = require('../../cacheMiddleware');
const { ProfileBusyError } = require('./instagram-capacity');

const { parseReels } = require('../scrapers/facebook-profile-reels');
const env = { SCRAPE_CREATORS_API_KEY: 'fixture' };
const proxies = { ...env, RAYOBYTE_PROXY_URL: 'primary', PROXY_URL: 'backup' };
const url = 'https://www.facebook.com/example';
const target = reelsTarget({ handle: '@example' });
const item = n => ({ id: 'story'+n, video_id: n, post_id: n, url: 'https://www.facebook.com/reel/'+n,
    creation_time: '2025-01-01', author: { id: '123', name: 'Page', url } });
const sample = { success: true, reels: [item('123')], cursor: 'next+1=', next_page_id: 'collection=', credits_charged: 8 };
const charge = cost => assert.equal(cost, 1);
const options = { env, notify: () => {} };

test('GET /v1/facebook/profile/reels parses public stories and uses both tokens for the next page', async () => {
    const node = { id: 'story123', post_id: '123', creation_time: 1700000000,
        short_form_video_context: { video: { id: '123' }, video_owner: item('123').author } };
    const feed = { id: sample.next_page_id, aggregated_fb_shorts: {
        page_info: { has_next_page: true, end_cursor: sample.cursor }, edges: [{ profile_reel_node: { node } }] } };
    const raw = parseReels('<script type="application/json">' + JSON.stringify(feed) + '</script>');
    assert.throws(() => parseReels('<html>Login</html>'));
    let reads = 0;
    const lookup = createProfileReels({ ...options, env: proxies, read: async () => { reads++; return raw; },
        fetchPage: async q => {
            assert.equal(q.cursor, sample.cursor);
            assert.equal(q.next_page_id, sample.next_page_id);
            return { success: true, reels: [item('456')] };
        } });
    const { data: a } = await lookup(target, charge, 1);
    assert.equal(a.reels[0].stats.views, null);
    const next = reelsTarget({ url, cursor: a.cursor, next_page_id: a.next_page_id });
    const { data: b } = await lookup(next, charge, 1);
    assert.equal(b.has_more, false);
    assert.equal(b.reels[0].video_id, '456');
    assert.equal(reads, 1);
    await assert.rejects(createProfileReels({ ...options, fetchPage: async () => sample })(next, assert.fail, 1));
});

test('incomplete primary falls through to backup, then managed only when necessary', async () => {
    const calls = [], alerts = [];
    const lookup = createProfileReels({ env: proxies, notify: e => alerts.push(e), read: async (_, proxy) => {
        calls.push(proxy);
        return calls.length === 2 ? sample : { ...sample, reels: null };
    }, fetchPage: async q => { assert.equal(q.url, url); calls.push('managed'); return sample; } });
    await lookup(target, charge, 1);
    await lookup(target, charge, 1);
    assert.deepEqual(calls, ['primary', 'backup', 'primary', 'backup', 'managed']);
    assert.deepEqual(alerts.map(a => a.stage), ['Rayobyte', 'Decodo']);
    assert.ok(alerts.every(a => a.params.platform === 'Facebook'));
    for (const patch of [{ reels: [] }, { reels: [item('1'), item('1')] }, { reels: [{ ...item('1'), author: { url: url+'x' } }] }]) {
        const bad = createProfileReels({ ...options, fetchPage: async () => ({ ...sample, ...patch }) });
        await assert.rejects(bad(target, assert.fail, 1), { statusCode: 502 });
    }
});

test('fresh by default, shared duplicates, failed debit and free provider hits', async () => {
    let calls = 0;
    const lookup = createProfileReels({ ...options, fetchPage: async () => ({ ...sample, cached: ++calls === 4 }) });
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
    const lookup = createProfileReels({ env, now: () => now, notify: e => alerts.push(e), fetchPage: async () => {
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

test('GET /v1/facebook/profile/reels HTTP validation, low balance, overload, timeout and logging', async () => {
    const app = express(), costs = [], alerts = [], logs = [];
    let jobs = 0;
    const lookup = createProfileReels({ ...options, notify: a => alerts.push(a), runLookup: async task => {
        if (++jobs === 2) throw new ProfileBusyError();
        return task();
    }, fetchPage: async q => {
        if (q.url.endsWith('/123')) throw Object.assign(Error('ScrapeCreators secret'), { code: 'ERR_CANCELED' });
        return sample;
    } });
    app.use('/v1', publicApiErrors, universalCacheMiddleware);
    app.get(endpoint, (req, res, next) => { req.user = { credits: Number(req.get('balance')) }; next(); },
        profileReels({ lookup, chargeProfile: async (user, cost) => { costs.push(cost); return user.credits - cost; },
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
    for (const bad of [{}, { url, next_page_id: 'abc' }, { url, cursor: ' ' }, { url, cursor: 'abc' }, { url: 'https://www.facebook.com.evil.org/groups/test' },
        { url: url + '/posts/1' }, { url, cache_max_age: '1d' }]) await send(bad, 400);
    await send({ url }, 403, 0);
    assert.equal((await send({ url }, 200)).total_returned, 1);
    await send({ url }, 503);
    await send({ handle: '123' }, 504);
    assert.deepEqual(costs, [1]);
    assert.equal(logs.length, 11);
    assert.deepEqual(alerts.map(a => a.stage), ['Queue', 'ScrapeCreators', 'Endpoint']);
    assert.doesNotMatch(JSON.stringify([alerts, logs]), /secret|fixture|example|366190054572553/);
});
