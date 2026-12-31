const test = require('node:test');
const assert = require('node:assert/strict');
const { once } = require('node:events');
const axios = require('axios');
const express = require('express');
const { videoDetails } = require('../youtube/video');
const { fromWatch, normalizeVideo, parseVideoUrl } = require('../scrapers/youtube-video');
const { createVideoLookup } = require('./youtube-video');
const { ProfileBusyError } = require('./instagram-capacity');
const { publicApiErrors } = require('../utils/public-api-errors');
const { universalCacheMiddleware } = require('../../cacheMiddleware');

const id = 'jNQXAC9IVRw';
const target = { ...parseVideoUrl('https://youtu.be/' + id), language: 'en' };
const channel = { id: 'UC' + 'A'.repeat(22), title: 'Test', url: 'https://www.youtube.com/@Example' };
const raw = { id, title: 'Test }; " video', thumbnail: 'https://i.ytimg.com/vi/' + id + '/hqdefault.jpg',
    durationMs: 19000, channel, description: 'A post about ScrapeCreators https://example.org' };
const env = { PROXY_URL: 'backup', RAYOBYTE_PROXY_URL: 'primary', SCRAPE_CREATORS_API_KEY: 'fixture' };
const user = { id: 'one', credits: 201 };
const charge = (account, amount) => account.credits - amount;
const fixture = options => createVideoLookup({ env, read: async () => raw, fallback: assert.fail, notify: () => {}, ...options });

function document(status = { status: 'OK' }, videoId = id) {
    const player = { playabilityStatus: status,
        videoDetails: { videoId, title: raw.title, shortDescription: raw.description, lengthSeconds: '19',
            channelId: channel.id, author: channel.title, thumbnail: { thumbnails: [{ url: raw.thumbnail }] }, viewCount: '12345' },
        microformat: { playerMicroformatRenderer: { canonicalUrl: 'https://www.youtube.com/shorts/' + id,
            ownerProfileUrl: channel.url, likeCount: '123', publishDate: '2024-02-03T01:02:03Z' } },
        captions: { playerCaptionsTracklistRenderer: { captionTracks: [{ name: { simpleText: 'English' },
            languageCode: 'en', baseUrl: 'https://private.test', trackingParams: 'secret' }] } } };
    const item = { lockupViewModel: { contentId: '12345678901', contentType: 'LOCKUP_CONTENT_TYPE_VIDEO',
        metadata: { lockupMetadataViewModel: { title: { content: 'Another' } } } } };
    const data = { currentVideoEndpoint: { watchEndpoint: { videoId: id } },
        contents: { twoColumnWatchNextResults: { secondaryResults: { secondaryResults: {
            results: [{ itemSectionRenderer: { contents: [item] } }] } } } },
        engagementPanels: [{ engagementPanelSectionListRenderer: { panelIdentifier: 'engagement-panel-comments-section',
            header: { contextualInfo: { runs: [{ text: '2.5K' }] } } } }] };
    return '<script>var ytInitialPlayerResponse = ' + JSON.stringify(player) + ';var extra = {};</script>' +
        '<script>window["ytInitialData"] = ' + JSON.stringify(data) + ';</script>';
}

test('GET /v1/youtube/video validates URLs and never uses untrusted hosts or query options', () => {
    for (const path of ['watch?v=' + id, 'live/' + id, 'embed/' + id, 'shorts/' + id]) {
        assert.equal(parseVideoUrl('https://m.youtube.com/' + path).url, target.url);
    }
    assert.equal(parseVideoUrl('https://youtu.be/' + id + '?si=secret').url, target.url);
    for (const url of [null, [target.url], 'https://youtube.com.evil/watch?v=' + id, target.url + '&v=' + id,
        'https://name@youtu.be/' + id, 'file:///watch?v=' + id, 'https://youtube.com/@Example', 'https://youtu.be/short']) {
        assert.equal(parseVideoUrl(url), undefined);
    }
});

test('public metadata, nested recommendations and caption labels survive, signed URLs stay private', async t => {
    t.mock.method(axios, 'get', async (url, options) => {
        assert.equal(url, target.url + '&hl=fr');
        assert.equal(options.headers['Accept-Language'], 'fr');
        assert.equal(options.maxRedirects, 0);
        assert.ok(options.maxContentLength && options.signal);
        return { headers: { 'content-type': 'text/html' }, data: document() };
    });
    const lookup = createVideoLookup({ env: { PROXY_URL: 'http://proxy.test' }, notify: () => {} });
    const result = await lookup({ ...target, language: 'fr' }, undefined, user, charge);
    assert.equal(result.title, raw.title);
    assert.equal(result.type, 'short');
    assert.equal(result.durationFormatted, '00:00:19');
    assert.equal(result.channel.handle, 'Example');
    assert.equal(result.commentCountInt, 2500);
    assert.equal(result.likeCountInt, 123);
    assert.equal(result.viewCountInt, 12345);
    assert.equal(result.watchNextVideos[0].title, 'Another');
    assert.equal(result.captionTracks[0].languageCode, 'en');
    assert.equal(result.description, raw.description);
    assert.doesNotMatch(JSON.stringify(result), /private\.test|secret/);
    assert.equal(normalizeVideo(raw, target).commentCountInt, null);
});

test('rejects challenges, private pages, missing fields and a different video even on HTTP 200', async () => {
    assert.throws(() => fromWatch(document({ status: 'LOGIN_REQUIRED' }), target));
    assert.throws(() => fromWatch(document({ status: 'OK' }, '12345678901'), target));
    assert.throws(() => fromWatch('<title>Before you continue</title>', target));
    assert.throws(() => normalizeVideo({ ...raw, channel: null }, target));
    let calls = 0;
    const lookup = fixture({ read: async () => {
        calls++;
        return fromWatch(document({ status: 'LOGIN_REQUIRED', reason: 'Private video' }), target);
    } });
    await assert.rejects(lookup(target, undefined, user, assert.fail), { statusCode: 404 });
    assert.equal(calls, 1);
});

test('GET /v1/youtube/video stops on explicit unavailability from the player or managed provider', async t => {
    const alerts = [];
    const message = 'This video is unavailable';
    const lookup = fixture({ notify: e => alerts.push(e), read: async () => fromWatch(document({ status: 'ERROR', reason: message }), target) });
    await assert.rejects(lookup(target, undefined, user, assert.fail), { statusCode: 404 });
    assert.deepEqual(alerts, []);
    t.mock.method(axios, 'get', async () => {
        throw Object.assign(Error('private'), { response: { status: 500, data: { success: false, message } } });
    });
    const managed = createVideoLookup({ env: { SCRAPE_CREATORS_API_KEY: 'fixture' }, notify: assert.fail });
    await assert.rejects(managed(target, undefined, user, assert.fail), { statusCode: 404 });
});

test('invalid primary and backup are rejected before a single validated managed debit', async t => {
    const visits = [], alerts = [];
    t.mock.method(axios, 'get', async (url, options) => {
        assert.equal(url, 'https://api.scrapecreators.com/v1/youtube/video');
        visits.push(options.params);
        return { data: { ...raw, success: true, credits_remaining: 555, debug: 'secret',
            credits_charged: options.params.cache_max_age ? 0 : 22 } };
    });
    const lookup = createVideoLookup({ env, notify: e => alerts.push(e), read: async (_, proxy) => {
        visits.push(proxy);
        return proxy === 'primary' ? { ...raw, id: '12345678901' } : { ...raw, thumbnail: null };
    } });
    const fresh = await lookup(target, undefined, user, charge);
    assert.equal(fresh.credits_charged, 1);
    assert.equal(fresh.credits_remaining, 200);
    assert.equal(fresh.debug, undefined);
    for (let i = 0; i < 2; i++) {
        const hit = await lookup(target, '1d', user, assert.fail);
        assert.equal(hit.credits_charged, 0);
        assert.equal(hit.credits_remaining, 201);
    }
    assert.deepEqual(visits.slice(0, 3), ['primary', 'backup', { url: target.url, language: 'en' }]);
    assert.equal(visits.length, 9);
    assert.equal(visits.at(-1).cache_max_age, '1d');
    assert.ok(alerts.every(a => a.video && !a.videos));
});

test('video cache separates language and freshness, shares duplicates and excludes failed debits', async () => {
    let reads = 0, clock = 1;
    const lookup = fixture({ now: () => clock, read: async () => { reads++; return raw; } });
    await assert.rejects(lookup(target, '1d', user, () => { throw Error('debit'); }), /debit/);
    const [a, b] = await Promise.all([lookup(target, '1d', user, charge),
        lookup(target, '1d', { id: 'two', credits: 7 }, assert.fail)]);
    assert.equal(a.credits_charged, 1);
    assert.equal(b.credits_charged, 0);
    assert.equal(b.credits_remaining, 7);
    await lookup(target, '1d', user, assert.fail);
    await lookup({ ...target, language: 'es' }, '1d', user, charge);
    await lookup(target, undefined, user, charge);
    clock += 86400001;
    await lookup(target, '1d', user, charge);
    assert.equal(reads, 5);
});

test('video cooldowns pause failing providers and leave the backup active', async () => {
    const calls = [];
    let clock = 1;
    const lookup = fixture({ now: () => clock, read: async (_, proxy) => {
        calls.push(proxy);
        if (proxy === 'primary') throw Error('secret');
        return raw;
    } });
    for (let i = 0; i < 4; i++) await lookup(target, undefined, user, charge);
    assert.deepEqual(calls, ['primary', 'backup', 'primary', 'backup', 'primary', 'backup', 'backup']);
    clock += 300000;
    await lookup(target, undefined, user, charge);
    assert.equal(calls.at(-2), 'primary');
});

test('GET /v1/youtube/video handles validation, low balance, queue, thresholds, sanitized HTTP and logs', async t => {
    const app = express(), logs = [], depletion = [];
    let attempts = 0;
    const lookup = fixture({ env: { PROXY_URL: 'primary' }, read: async input => {
        attempts++;
        if (input.language === 'es') throw new ProfileBusyError();
        if (input.language === 'it') return fromWatch(document({ status: 'ERROR', reason: 'This video is unavailable' }), input);
        if (input.language === 'de') throw Object.assign(Error('secret https://private.test'), { response: { status: 403 } });
        if (input.language === 'fr') throw Object.assign(Error('private'), { code: 'ETIMEDOUT' });
        return raw;
    } });
    app.use('/v1', publicApiErrors, universalCacheMiddleware);
    app.get('/v1/youtube/video', (req, res, next) => {
        req.user = { id: 'one', credits: Number(req.get('balance')) }; next();
    }, videoDetails({ lookup, chargeProfile: charge, logApiRequest: async (_, ...args) => logs.push(args),
        sequenzy: { trackCreditDepletion: (_, value) => depletion.push(value) } }));
    const server = app.listen(0, '127.0.0.1');
    t.after(() => server.close());
    await once(server, 'listening');
    async function send(query, status, credits = 201) {
        const res = await fetch('http://127.0.0.1:' + server.address().port + '/v1/youtube/video?' + query,
            { headers: { balance: String(credits) } });
        const body = await res.json();
        assert.equal(res.status, status);
        assert.equal(res.headers.get('cache-control'), 'private, no-store');
        if (status === 503) assert.equal(res.headers.get('retry-after'), '5');
        if (status !== 200) {
            assert.equal(body.credits_charged, 0);
            assert.doesNotMatch(body.error, /secret|https|private|ScrapeCreators/);
        }
        return body;
    }
    const query = 'url=' + encodeURIComponent('https://youtu.be/' + id + '?si=secret');
    for (const q of ['', 'url=no', query + '&language=invalid', query + '&cache_max_age=6d']) await send(q, 400);
    await send(query, 403, 0);
    assert.equal(attempts, 0);
    await send(query + '&cache_max_age=1d', 200);
    assert.equal((await send(query + '&cache_max_age=1d', 200, 12)).credits_remaining, 12);
    assert.deepEqual(depletion, [200]);
    await send(query + '&language=es', 503);
    await send(query + '&language=de', 502);
    await send(query + '&language=fr', 504);
    await send(query + '&language=it', 404);
    assert.equal(logs.length, 11);
    assert.doesNotMatch(JSON.stringify(logs), /secret/);
});
