const test = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const { IncomingMessage, ServerResponse } = require('node:http');
const { profileVideos, videosTarget } = require('../tiktok/profile-videos');
const { createProfileVideos, endpoint } = require('./tiktok-profile-videos');
const axios = require('axios');
const { publicApiErrors } = require('../utils/public-api-errors');
const { universalCacheMiddleware } = require('../../cacheMiddleware');
const { ProfileBusyError } = require('./instagram-capacity');

const env = { PROXY_URL: 'primary', RAYOBYTE_PROXY_URL: 'backup', SCRAPE_CREATORS_API_KEY: 'fixture' };
const target = videosTarget({ handle: ' @Example ' });
const author = { uid: '6659752019493208069', unique_id: 'example' };
const item = { author, aweme_id: '7499229683859426602', statistics: { play_count: 0 }, video: { duration: 1000 } };
const sample = { success: true, aweme_list: [item], has_more: 1, max_cursor: 1734562353000, credits_charged: 5 };
const charge = n => assert.equal(n, 1);
const options = { env, notify: () => {} };

test('GET /v1/tiktok/profile/videos uses only v3, preserves cursors and filters mixed feeds', async t => {
    const q = videosTarget({ handle: '@Example', user_id: author.uid, region: 'gb', sort_by: 'popular',
        trim: 'true', include_pinned: 'false' });
    const next = { ...item, aweme_id: '7499229683859426603' };
    const other = { ...item, aweme_id: '7499229683859426604', author: { ...author, unique_id: 'other' } };
    let calls = 0;
    t.mock.method(axios, 'get', async (url, config) => {
        assert.equal(url, 'https://api.scrapecreators.com/v3/tiktok/profile/videos');
        assert.deepEqual(config.params, { ...q, max_cursor: calls ? String(sample.max_cursor) : undefined });
        return { data: ++calls === 1 ? { ...sample, aweme_list: [item, other, item] } :
            { ...sample, has_more: 0, max_cursor: 0, aweme_list: [next] } };
    });
    const lookup = createProfileVideos(options);
    const first = await lookup(q, charge, 1);
    const last = await lookup({ ...q, max_cursor: String(first.data.max_cursor) }, charge, 1);
    assert.deepEqual([...first.data.aweme_list, ...last.data.aweme_list].map(v => v.aweme_id), [item.aweme_id, next.aweme_id]);
    assert.equal(calls, 2);
});

test('fresh by default, shared duplicates, failed debit and free provider hits', async () => {
    let calls = 0;
    const lookup = createProfileVideos({ ...options, fetchPage: async () => ({ ...sample, cached: ++calls === 4 }) });
    await assert.rejects(lookup(target, () => { throw Error('debit'); }, 1), /debit/);
    const pair = await Promise.all([lookup(target, charge, 1), lookup(target, assert.fail, 1)]);
    assert.deepEqual(pair.map(r => r.credits_charged), [1, 0]);
    await lookup(target, charge, 1);
    assert.equal((await lookup(target, assert.fail, 1)).credits_charged, 0);
    assert.equal(calls, 4);
});

test('invalid pages are free and a verified empty page is allowed', async () => {
    for (const change of [{ success: false }, { max_cursor: undefined }, { max_cursor: '20' },
        { aweme_list: [{}] }, { aweme_list: [{ ...item, statistics: null }] },
        { aweme_list: [{ ...item, author: { ...author, unique_id: 'another' } }] }]) {
        const lookup = createProfileVideos({ ...options, fetchPage: async () => ({ ...sample, ...change }) });
        await assert.rejects(lookup({ ...target, max_cursor: '20' }, assert.fail, 1), { statusCode: 502 });
    }
    const lookup = createProfileVideos({ ...options, fetchPage: async () => ({ ...sample, aweme_list: [], has_more: false }) });
    assert.deepEqual((await lookup(target, charge, 1)).data.aweme_list, []);
});

test('three upstream failures pause calls and alerts are grouped and sanitized', async () => {
    const alerts = [];
    let now = 1000, calls = 0;
    const lookup = createProfileVideos({ env, now: () => now, notify: e => alerts.push(e), fetchPage: async () => {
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

test('GET /v1/tiktok/profile/videos HTTP validation, low balance, overload, timeout and logging', async () => {
    const app = express(), costs = [], alerts = [], logs = [];
    let jobs = 0;
    const lookup = createProfileVideos({ ...options, notify: a => alerts.push(a), runLookup: async task => {
        if (++jobs === 2) throw new ProfileBusyError();
        return task();
    }, fetchPage: async q => {
        if (q.region) throw Object.assign(Error('ScrapeCreators secret'), { code: 'ERR_CANCELED' });
        return sample;
    } });
    app.use('/v1', publicApiErrors, universalCacheMiddleware);
    app.get(endpoint, (req, res, next) => { req.user = { credits: Number(req.get('balance')) }; next(); },
        profileVideos({ lookup, chargeProfile: async (user, cost) => { costs.push(cost); return user.credits - cost; },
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
    const q = { user_id: author.uid };
    for (const bad of [{}, { handle: '@' }, { user_id: 'invalid' }, { ...q, sort_by: 'bad' },
        { ...q, trim: '1' }, { ...q, max_cursor: '-1' }, { ...q, region: 'USA' },
        { ...q, include_pinned: 'yes' }, { ...q, cache_max_age: '1d' }]) await send(bad, 400);
    await send(q, 403, 0);
    assert.equal((await send(q, 200)).aweme_list[0].aweme_id, item.aweme_id);
    await send(q, 503);
    await send({ ...q, region: 'us' }, 504);
    assert.deepEqual(costs, [1]);
    assert.equal(logs.length, 13);
    assert.deepEqual(alerts.map(a => a.stage), ['Queue', 'ScrapeCreators', 'Endpoint']);
    assert.doesNotMatch(JSON.stringify([alerts, logs]), /secret|fixture|6659752019493208069/);
});
