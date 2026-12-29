const test = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const { IncomingMessage, ServerResponse } = require('node:http');
const { post, postTarget } = require('../facebook/post');
const { createPost, endpoint } = require('./facebook-post');
const axios = require('axios');
const { publicApiErrors } = require('../utils/public-api-errors');
const { universalCacheMiddleware } = require('../../cacheMiddleware');
const { ProfileBusyError } = require('./instagram-capacity');

const { parsePost } = require('../scrapers/facebook-post');
const env = { SCRAPE_CREATORS_API_KEY: 'fixture' };
const proxies = { ...env, RAYOBYTE_PROXY_URL: 'primary', PROXY_URL: 'backup' };
const url = 'https://www.facebook.com/example/posts/123';
const target = postTarget({ url });
const sample = { success: true, author: { name: 'Demo' }, description: 'News', post_id: '123',
    creation_time: '2026-12-21T15:06:26Z', url, credits_charged: 7, credits_remaining: 9999, debug: 'secret' };
const charge = cost => assert.equal(cost, 1);
const options = { env, notify: () => {} };
const html = data => '<script type="application/json">' + JSON.stringify({ __bbox: { result: { data } } }) + '</script>';

test('GET /v1/facebook/post selects the requested public photo and preserves unknown counts', async t => {
    const node = { permalink_url: url + '/', post_id: '123', creation_time: 1700000000, actors: [sample.author],
        attachments: [{ styles: { attachment: { media: { photo_image: { uri: 'photo' } } } } }],
        comet_sections: { content: { story: { message: { text: 'News' } } } } };
    assert.deepEqual(postTarget({ url: url + '/?tracking=secret' }), target);
    assert.throws(() => parsePost('<title>Sign in</title>', target));
    assert.throws(() => parsePost(html({ node }), { url: url + '9' }));
    t.mock.method(axios, 'get', async (path, config) => {
        assert.equal(path, url);
        assert.equal(config.maxRedirects, 0);
        assert.equal(config.proxy, false);
        return { data: html({ node_v2: node }), headers: { 'content-type': 'text/html' } };
    });
    const lookup = createPost({ ...options, env: { PROXY_URL: 'http://proxy.test' }, fetchPage: assert.fail });
    const { data } = await lookup(target, charge, 1);
    assert.equal(data.stats.views, null);
    assert.equal(data.author.is_verified, null);
    assert.equal(data.media.image_url, 'photo');
});

test('reels join counters by post ID and never guess abbreviated totals', () => {
    const q = postTarget({ url: 'https://www.facebook.com/reel/987' });
    const video = { id: '987', creation_story: { post_id: '123', creation_time: 1700000000,
        privacy_scope: { description: 'Public' }, short_form_video_context: {
            video: { id: '987', playable_duration_in_ms: 1500 }, video_owner: sample.author,
            playback_video: { videoDeliveryLegacyFields: { browser_native_sd_url: 'video' } }
        } } };
    const d = parsePost(html({ video }) + html({ post_id: '123', feedback: { total_comment_count: 0,
        share_count_reduced: '21K' } }) + html({ post_id: '999', feedback: { total_comment_count: 42 } }), q);
    assert.equal(d.comment_count, 0);
    assert.equal(d.share_count, null);
    assert.equal(d.video.length_in_second, 1.5);
    video.creation_story.privacy_scope.description = 'Private';
    assert.throws(() => parsePost(html({ video }), q));
});

test('watch links preserve the video key and forward only requested cache ages', async t => {
    const watch = 'https://www.facebook.com/watch?v=123';
    const calls = [];
    t.mock.method(axios, 'get', async (path, config) => {
        assert.equal(path, 'https://api.scrapecreators.com' + endpoint);
        calls.push(config.params);
        return { data: { ...sample, url: watch, cached: true } };
    });
    const lookup = createPost({ ...options, env: proxies, read: assert.fail });
    for (const cache_max_age of [undefined, '3d', '3d']) {
        const q = postTarget({ url: watch + '&tracking=secret', cache_max_age });
        assert.equal((await lookup(q, assert.fail, 1)).credits_charged, 0);
    }
    assert.deepEqual(calls, [{ url: watch }, { url: watch, cache_max_age: '3d' }, { url: watch, cache_max_age: '3d' }]);
});

test('fresh by default, isolated opt-in cache, shared duplicates and failed debits', async () => {
    let calls = 0;
    const lookup = createPost({ ...options, env: proxies, read: async q => { calls++; return { ...sample, url: q.url }; }, fetchPage: assert.fail });
    const optIn = { ...target, cache_max_age: '1d' };
    await lookup(target, charge, 1);
    await assert.rejects(lookup(optIn, () => { throw Error('debit'); }, 1), /debit/);
    const pair = await Promise.all([lookup(optIn, charge, 1), lookup(optIn, assert.fail, 1), lookup(target, charge, 1)]);
    assert.deepEqual(pair.map(r => r.credits_charged), [1, 0, 1]);
    assert.equal((await lookup(optIn, assert.fail, 1)).data.cached, true);
    await lookup(target, charge, 1);
    await lookup({ ...optIn, url: 'https://www.facebook.com/other/posts/123' }, charge, 1);
    assert.equal(calls, 6);
});

test('incomplete primary falls through to backup, then managed only when necessary', async () => {
    const calls = [], alerts = [];
    const lookup = createPost({ env: proxies, notify: e => alerts.push(e), read: async (_, proxy) => {
        calls.push(proxy);
        return calls.length === 2 ? sample : { ...sample, post_id: null };
    }, fetchPage: async q => { assert.equal(q.url, target.url); calls.push('managed'); return sample; } });
    await lookup(target, charge, 1);
    await lookup(target, charge, 1);
    assert.deepEqual(calls, ['primary', 'backup', 'primary', 'backup', 'managed']);
    assert.deepEqual(alerts.map(a => a.stage), ['Rayobyte', 'Decodo']);
    assert.ok(alerts.every(a => a.params.platform === 'Facebook'));
    for (const patch of [{ post_id: null }, { url: 'https://www.linkedin.com/in/other' }, { author: null }]) {
        const bad = createPost({ ...options, fetchPage: async () => ({ ...sample, ...patch }) });
        await assert.rejects(bad(target, assert.fail, 1), { statusCode: 502 });
    }
});

test('three upstream failures pause calls and alerts are grouped and sanitized', async () => {
    const alerts = [];
    let now = 1000, calls = 0;
    const lookup = createPost({ env, now: () => now, notify: e => alerts.push(e), fetchPage: async () => {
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

test('GET /v1/facebook/post HTTP validation, low balance, overload, timeout and logging', async () => {
    const app = express(), costs = [], alerts = [], logs = [];
    let jobs = 0;
    const lookup = createPost({ ...options, notify: a => alerts.push(a), runLookup: async task => {
        if (++jobs === 2) throw new ProfileBusyError();
        return task();
    }, fetchPage: async q => {
        if (q.url.endsWith('/999')) throw Object.assign(Error('ScrapeCreators secret'), { code: 'ERR_CANCELED' });
        return sample;
    } });
    app.use('/v1', publicApiErrors, universalCacheMiddleware);
    app.get(endpoint, (req, res, next) => { req.user = { credits: Number(req.get('balance')) }; next(); },
        post({ lookup, chargeProfile: async (user, cost) => { costs.push(cost); return user.credits - cost; },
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
    for (const bad of [{}, { url: 'bad' }, { url: 'https://www.facebook.com.evil.org/posts/123' },
        { url, cache_max_age: '2d' }]) await send(bad, 400);
    await send({ url }, 403, 0);
    assert.equal((await send({ url }, 200)).description, 'News');
    await send({ url }, 503);
    await send({ url: 'https://www.facebook.com/demo/posts/999' }, 504);
    assert.deepEqual(costs, [1]);
    assert.equal(logs.length, 8);
    assert.deepEqual(alerts.map(a => a.stage), ['Queue', 'ScrapeCreators', 'Endpoint']);
    assert.doesNotMatch(JSON.stringify([alerts, logs]), /secret|fixture|example/);
});
