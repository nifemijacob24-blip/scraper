const test = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const { IncomingMessage, ServerResponse } = require('node:http');
const { collectionVideos, collectionTarget } = require('../tiktok/collection-videos');
const { createCollectionVideos, endpoint } = require('./tiktok-collection-videos');
const axios = require('axios');
const { publicApiErrors } = require('../utils/public-api-errors');
const { universalCacheMiddleware } = require('../../cacheMiddleware');
const { ProfileBusyError } = require('./instagram-capacity');

const env = { PROXY_URL: 'primary', RAYOBYTE_PROXY_URL: 'backup', SCRAPE_CREATORS_API_KEY: 'fixture' };
const url = 'https://www.tiktok.com/@example/collection/My-list-7665668414573546258';
const target = collectionTarget({ url: url + '?tracking=secret' });
const item = { id: '7663018809392909588', author: { id: '123', uniqueId: 'creator' },
    video: { duration: 68 }, stats: { playCount: 0 } };
const sample = { success: true, status_code: 0, status_msg: '', collection_id: '7665668414573546258',
    videos: [item], has_more: true, max_cursor: 'next+1=', credits_charged: 5, debug: 'secret' };
const charge = n => assert.equal(n, 1);
const options = { env, notify: () => {} };

test('GET /v1/tiktok/collection/videos sends the canonical URL and preserves the next cursor', async t => {
    let calls = 0;
    t.mock.method(axios, 'get', async (path, config) => {
        assert.equal(path, 'https://api.scrapecreators.com' + endpoint);
        assert.deepEqual(config.params, { url, cursor: calls ? sample.max_cursor : undefined });
        assert.equal(config.maxRedirects, 0);
        return { data: ++calls === 1 ? sample :
            { ...sample, has_more: false, max_cursor: '2', videos: [{ ...item, id: '987' }] } };
    });
    const lookup = createCollectionVideos(options);
    const first = await lookup(target, charge, 1);
    const last = await lookup(collectionTarget({ url, cursor: first.data.max_cursor }), charge, 1);
    assert.deepEqual([...first.data.videos, ...last.data.videos].map(v => v.id), [item.id, '987']);
    assert.equal(calls, 2);
});

test('invalid pages are free and verified empty final pages are allowed', async () => {
    for (const patch of [{ success: false }, { collection_id: '999' }, { max_cursor: null },
        { max_cursor: 'current' }, { status_code: 1 }, { videos: [] }, { videos: [item, item] },
        { videos: [{ ...item, author: null }] }]) {
        const lookup = createCollectionVideos({ ...options, fetchPage: async () => ({ ...sample, ...patch }) });
        await assert.rejects(lookup({ ...target, cursor: 'current' }, assert.fail, 1), { statusCode: 502 });
    }
    const lookup = createCollectionVideos({ ...options, fetchPage: async () => ({ ...sample, videos: [], has_more: false }) });
    assert.deepEqual((await lookup(target, charge, 1)).data.videos, []);
});

test('fresh by default, shared duplicates, failed debit and free provider hits', async () => {
    let calls = 0;
    const lookup = createCollectionVideos({ ...options, fetchPage: async () => ({ ...sample, cached: ++calls === 4 }) });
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
    const lookup = createCollectionVideos({ env, now: () => now, notify: e => alerts.push(e), fetchPage: async () => {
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

test('GET /v1/tiktok/collection/videos HTTP validation, low balance, overload, timeout and logging', async () => {
    const app = express(), costs = [], alerts = [], logs = [];
    let jobs = 0;
    const lookup = createCollectionVideos({ ...options, notify: a => alerts.push(a), runLookup: async task => {
        if (++jobs === 2) throw new ProfileBusyError();
        return task();
    }, fetchPage: async q => {
        if (q.cursor) throw Object.assign(Error('ScrapeCreators secret'), { code: 'ERR_CANCELED' });
        return sample;
    } });
    app.use('/v1', publicApiErrors, universalCacheMiddleware);
    app.get(endpoint, (req, res, next) => { req.user = { credits: Number(req.get('balance')) }; next(); },
        collectionVideos({ lookup, chargeProfile: async (user, cost) => { costs.push(cost); return user.credits - cost; },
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
    const q = { url };
    for (const bad of [{}, { url: url.replace('.com', '.com.invalid') }, { url: url.replace('collection', 'video') },
        { ...q, cursor: '' }, { ...q, cache_max_age: '1d' }]) await send(bad, 400);
    await send(q, 403, 0);
    assert.equal((await send(q, 200)).videos[0].id, item.id);
    await send(q, 503);
    await send({ ...q, cursor: 'secret' }, 504);
    assert.deepEqual(costs, [1]);
    assert.equal(logs.length, 9);
    assert.deepEqual(alerts.map(a => a.stage), ['Queue', 'ScrapeCreators', 'Endpoint']);
    assert.doesNotMatch(JSON.stringify([alerts, logs]), /secret|fixture|example/);
});
