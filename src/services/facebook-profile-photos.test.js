const test = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const { IncomingMessage, ServerResponse } = require('node:http');
const { profilePhotos, photosTarget } = require('../facebook/profile-photos');
const { createProfilePhotos, endpoint } = require('./facebook-profile-photos');
const { publicApiErrors } = require('../utils/public-api-errors');
const { universalCacheMiddleware } = require('../../cacheMiddleware');
const { ProfileBusyError } = require('./instagram-capacity');

const { parsePhotos } = require('../scrapers/facebook-profile-photos');
const env = { SCRAPE_CREATORS_API_KEY: 'fixture' };
const proxies = { ...env, RAYOBYTE_PROXY_URL: 'primary', PROXY_URL: 'backup' };
const url = 'https://www.facebook.com/example';
const target = photosTarget({ handle: '@example' });
const item = n => ({ photo_id: n, url: 'https://www.facebook.com/photo.php?fbid=' + n,
    thumbnail: 'https://scontent.xx.fbcdn.net/small.jpg',
    viewer_image: { uri: 'https://scontent.xx.fbcdn.net/full.jpg', width: 800, height: 600 } });
const sample = { success: true, photos: [item('123')], cursor: 'next+1=', next_page_id: 'collection=', credits_charged: 8 };
const charge = cost => assert.equal(cost, 1);
const options = { env, notify: () => {} };

test('GET /v1/facebook/profile/photos parses public photos and uses both tokens for the next page', async () => {
    const photo = item('123');
    const node = { __typename: 'Photo', id: '123', viewer_image: photo.viewer_image, accessibility_caption: 'Test' };
    const collection = { id: sample.next_page_id, pageItems: {
        page_info: { has_next_page: true, end_cursor: sample.cursor },
        edges: [{ node: { node, image: { uri: photo.thumbnail }, url: photo.url } }] } };
    const feed = { section_type: 'PHOTOS', url: 'https://web.facebook.com/example/photos',
        all_collections: { nodes: [{ id: collection.id, style_renderer: { collection } }] } };
    const html = '<script type="application/json">' + JSON.stringify(feed) + '</script>';
    const raw = parsePhotos(html, target);
    assert.deepEqual(photosTarget({ url: feed.url + '/?ref=test' }), target);
    assert.throws(() => parsePhotos('<html>Login</html>', target));
    assert.throws(() => parsePhotos(html, photosTarget({ handle: 'wrong' })));
    assert.throws(() => parsePhotos(html.replace('has_next_page', 'other'), target));
    let reads = 0;
    const lookup = createProfilePhotos({ ...options, env: proxies, read: async () => { reads++; return raw; },
        fetchPage: async q => {
            assert.equal(q.cursor, sample.cursor);
            assert.equal(q.next_page_id, sample.next_page_id);
            return { success: true, photos: [item('456')] };
        } });
    const { data: a } = await lookup(target, charge, 1);
    assert.deepEqual(a.photos[0], { id: '123', url: photo.url, caption: 'Test', thumbnail: photo.thumbnail,
        high_res_image: photo.viewer_image.uri, dimensions: { width: 800, height: 600 } });
    assert.equal(a.has_more, true);
    const next = photosTarget({ url, cursor: a.cursor, next_page_id: a.next_page_id });
    const { data: b } = await lookup(next, charge, 1);
    assert.equal(b.has_more, false);
    assert.equal(b.photos[0].id, '456');
    assert.equal(reads, 1);
    await assert.rejects(createProfilePhotos({ ...options, fetchPage: async () => sample })(next, assert.fail, 1));
});

test('incomplete primary falls through to backup, then managed only when necessary', async () => {
    const calls = [], alerts = [];
    const lookup = createProfilePhotos({ env: proxies, notify: e => alerts.push(e), read: async (_, proxy) => {
        calls.push(proxy);
        return calls.length === 2 ? sample : { ...sample, photos: null };
    }, fetchPage: async q => { assert.equal(q.url, url); calls.push('managed'); return sample; } });
    await lookup(target, charge, 1);
    await lookup(target, charge, 1);
    assert.deepEqual(calls, ['primary', 'backup', 'primary', 'backup', 'managed']);
    assert.deepEqual(alerts.map(a => a.stage), ['Rayobyte', 'Decodo']);
    assert.ok(alerts.every(a => a.params.platform === 'Facebook'));
    for (const patch of [{ photos: [] }, { photos: [item('1'), item('1')] }, { next_page_id: null },
        { photos: [{ ...item('1'), url: item('2').url }] }, { photos: [{ ...item('1'), thumbnail: null, viewer_image: null }] },
        { photos: [{ ...item('1'), thumbnail: 'https://example.org' }] }]) {
        const bad = createProfilePhotos({ ...options, fetchPage: async () => ({ ...sample, ...patch }) });
        await assert.rejects(bad(target, assert.fail, 1), { statusCode: 502 });
    }
});

test('empty final page, opaque cursors and sanitized managed requests', async t => {
    const axios = require('axios');
    const next = photosTarget({ url, cursor: sample.cursor, next_page_id: sample.next_page_id });
    t.mock.method(axios, 'get', async (address, config) => {
        assert.equal(address, 'https://api.scrapecreators.com' + endpoint);
        assert.deepEqual(config.params, next);
        assert.equal(config.headers['x-api-key'], env.SCRAPE_CREATORS_API_KEY);
        assert.equal(config.maxRedirects, 0);
        assert.ok(config.signal);
        return { data: { success: true, photos: [], cursor: null, debug: 'secret', credits_remaining: 50 } };
    });
    const lookup = createProfilePhotos({ ...options, env: proxies, read: assert.fail });
    const result = await lookup(next, charge, 1);
    assert.deepEqual(result.data, { url, has_more: false, photos: [], total_returned: 0, cursor: null, next_page_id: null });
});

test('fresh by default, shared duplicates, failed debit and free provider hits', async () => {
    let calls = 0;
    const lookup = createProfilePhotos({ ...options, fetchPage: async () => ({ ...sample, cached: ++calls === 4 }) });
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
    const lookup = createProfilePhotos({ env, now: () => now, notify: e => alerts.push(e), fetchPage: async () => {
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

test('GET /v1/facebook/profile/photos HTTP validation, low balance, overload, timeout and logging', async () => {
    const app = express(), costs = [], alerts = [], logs = [];
    let jobs = 0;
    const lookup = createProfilePhotos({ ...options, notify: a => alerts.push(a), runLookup: async task => {
        if (++jobs === 2) throw new ProfileBusyError();
        return task();
    }, fetchPage: async q => {
        if (q.url.endsWith('/123')) throw Object.assign(Error('ScrapeCreators secret'), { code: 'ERR_CANCELED' });
        return sample;
    } });
    app.use('/v1', publicApiErrors, universalCacheMiddleware);
    app.get(endpoint, (req, res, next) => { req.user = { credits: Number(req.get('balance')) }; next(); },
        profilePhotos({ lookup, chargeProfile: async (user, cost) => { costs.push(cost); return user.credits - cost; },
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
