const test = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const { IncomingMessage, ServerResponse } = require('node:http');
const { video, detailsTarget } = require('../tiktok/video');
const { createVideo, endpoint } = require('./tiktok-video');
const axios = require('axios');
const { publicApiErrors } = require('../utils/public-api-errors');
const { universalCacheMiddleware } = require('../../cacheMiddleware');
const { ProfileBusyError } = require('./instagram-capacity');

const { readVideo } = require('../scrapers/tiktok-video');
const env = { PROXY_URL: 'primary', RAYOBYTE_PROXY_URL: 'backup', SCRAPE_CREATORS_API_KEY: 'fixture' };
const url = 'https://www.tiktok.com/@fixture/video/7499229683859426602';
const target = detailsTarget({ url });
const id = target.id;
const media = 'https://cdn.example.org/video';
const address = { url_list: [media] };
const detail = { aweme_id: id, author: { uid: '123', unique_id: 'fixture' }, desc: 'Example',
    statistics: { play_count: 10, digg_count: 0, comment_count: 1, share_count: 0 },
    video: { cover: address, play_addr: address, duration: 2000 } };
const sample = { success: true, aweme_detail: detail, credits_charged: 10 };
const charge = n => assert.equal(n, 1);
const options = { env, notify: () => {}, read: async () => sample, fetchPage: assert.fail };

test('GET /v1/tiktok/video reads one HTML page and only downloads captions on request', async t => {
    const captions = 'https://v16-webapp.tiktokcdn-eu.com/sub.vtt';
    const itemStruct = { id, desc: 'Example', author: { id: '123', uniqueId: 'fixture' },
        stats: { playCount: 10, diggCount: 0, commentCount: 1, shareCount: 0 },
        video: { duration: 2, cover: media, playAddr: media, subtitleInfos: [{ Format: 'webvtt', Url: captions }] } };
    const state = { __DEFAULT_SCOPE__: { 'webapp.video-detail': { itemInfo: { itemStruct } } } };
    const html = '<script id="__UNIVERSAL_DATA_FOR_REHYDRATION__">' + JSON.stringify(state) + '</script>';
    const calls = [];
    t.mock.method(axios, 'get', async (address, config) => {
        assert.equal(config.maxRedirects, 0);
        calls.push(address);
        return { data: address === url ? html : 'WEBVTT\n\n00:00.000 --> 00:01.000\nExample' };
    });
    const first = await readVideo(target, 'http://proxy.test');
    assert.equal(first.aweme_detail.video.duration, 2000);
    assert.equal(first.transcript, null);
    const second = await readVideo({ ...target, get_transcript: 'true', trim: 'true' }, 'http://proxy.test');
    assert.match(second.transcript, /WEBVTT/);
    assert.deepEqual(calls, [url, url, captions]);
});

test('mismatches and partial results trigger fallback and independent cooldowns', async () => {
    const calls = [], alerts = [];
    let now = 0;
    const lookup = createVideo({ env, now: () => now, notify: e => alerts.push(e), read: async (_, proxy) => {
        calls.push(proxy);
        if (now && proxy === 'backup') return sample;
        return proxy === 'primary' ? { ...sample, aweme_detail: { ...detail, aweme_id: '42' } } : {};
    }, fetchPage: async () => { calls.push('paid'); return sample; } });
    for (let i = 0; i < 4; i++) await lookup(target, charge, 1);
    assert.deepEqual(calls, [...Array(3).fill(['primary', 'backup', 'paid']).flat(), 'paid']);
    assert.deepEqual(alerts.map(a => a.stage), ['Decodo', 'Rayobyte']);
    now = 300001;
    await lookup(target, charge, 1);
    assert.deepEqual(calls.slice(-2), ['primary', 'backup']);
    assert.doesNotMatch(JSON.stringify(alerts), /fixture|primary/);
});

test('local cache is opt-in, fresh by default, isolated by options and only written after debit', async () => {
    let calls = 0;
    const lookup = createVideo({ ...options, read: async () => { calls++; return sample; } });
    const q = { ...target, cache_max_age: '1d' };
    await assert.rejects(lookup(q, () => { throw Error('debit'); }, 1), /debit/);
    await lookup(q, charge, 1);
    const hit = await lookup(q, assert.fail, 1);
    assert.equal(hit.data.cached, true);
    assert.ok(hit.data.cached_at);
    assert.equal(hit.credits_charged, 0);
    await lookup(target, charge, 1);
    await lookup({ ...q, trim: 'true' }, charge, 1);
    await lookup({ ...q, get_transcript: 'true' }, charge, 1);
    assert.equal(calls, 5);
});

test('managed v2 receives opt-in cache age only, cached results are free and missing downloads fail', async t => {
    let calls = 0;
    t.mock.method(axios, 'get', async (address, { params }) => {
        assert.equal(address, 'https://api.scrapecreators.com/v2/tiktok/video');
        assert.equal('cache_max_age' in params, ++calls === 1);
        return { data: calls === 1 ? { ...sample, cached: true, download_media_urls: [media] } : sample };
    });
    const lookup = createVideo({ env, notify: () => {}, read: assert.fail });
    const q = { ...target, download_media: 'true' };
    assert.equal((await lookup({ ...q, cache_max_age: '3d' }, assert.fail, 11)).credits_charged, 0);
    await assert.rejects(lookup(q, assert.fail, 11), { statusCode: 502 });
    await lookup(detailsTarget({ url: 'https://www.tiktok.com/@fixture/photo/' + id }), charge, 1);
    assert.equal(calls, 3);
});

test('GET /v1/tiktok/video HTTP pricing, shared duplicates, threshold, alerts and privacy', async () => {
    const app = express(), costs = [], alerts = [], logs = [], thresholds = [];
    let paid = 0;
    const lookup = createVideo({ env, notify: e => alerts.push(e), read: async q => {
        if (q.trim === 'true') throw new ProfileBusyError();
        return sample;
    }, fetchPage: async q => {
        paid++;
        if (q.region) throw Object.assign(Error('ScrapeCreators secret'), { code: 'ERR_CANCELED' });
        return { ...sample, download_media_urls: [media, media] };
    } });
    app.use('/v1', publicApiErrors, universalCacheMiddleware);
    app.get(endpoint, (req, res, next) => { req.user = { credits: Number(req.get('balance')) }; next(); },
        video({ lookup, sequenzy: { trackCreditDepletion: (_, n) => thresholds.push(n) }, chargeProfile: async (user, cost) => { costs.push(cost); return user.credits - cost; },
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
    for (const bad of [{}, { url: 'https://example.com' }, { url, download_media: 'yes' },
        { url, region: 'USA' }, { url, cache_max_age: '2d' }]) await send(bad, 400);
    const q = { url, download_media: 'true' };
    await send(q, 403, 10);
    assert.equal(paid, 0);
    await send({ url }, 200);
    await send({ url, download_media: 'false' }, 200);
    const [first, second] = await Promise.all([send(q, 200, 205, 11), send(q, 200, 205, 0)]);
    assert.equal(first.credits_remaining, 194);
    assert.equal(second.credits_remaining, 205);
    assert.equal(first.download_media_urls.length, 2);
    assert.deepEqual(thresholds, [194]);
    await send({ url, trim: 'true' }, 503);
    assert.equal(paid, 1);
    await send({ url, region: 'us' }, 504);
    assert.equal(paid, 2);
    assert.deepEqual(costs, [1, 1, 11]);
    assert.equal(logs.length, 12);
    assert.deepEqual(alerts.map(a => a.stage), ['Queue', 'ScrapeCreators', 'Endpoint']);
    assert.doesNotMatch(JSON.stringify([alerts, logs]), /secret|fixture/);
});
