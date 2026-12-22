const test = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const { IncomingMessage, ServerResponse } = require('node:http');
const { transcript, transcriptTarget } = require('../tiktok/transcript');
const { createTranscript, endpoint } = require('./tiktok-transcript');
const axios = require('axios');
const { publicApiErrors } = require('../utils/public-api-errors');
const { universalCacheMiddleware } = require('../../cacheMiddleware');
const { ProfileBusyError } = require('./instagram-capacity');

const { readTranscript, captionUrl } = require('../scrapers/tiktok-transcript');
const env = { PROXY_URL: 'primary', RAYOBYTE_PROXY_URL: 'backup', SCRAPE_CREATORS_API_KEY: 'fixture' };
const url = 'https://www.tiktok.com/@fixture/video/7499229683859426602';
const target = transcriptTarget({ url });
const sample = { url, id: target.id, transcript: 'WEBVTT\n\n00:00:00.000 --> 00:00:02.000\nHello' };
const charge = n => assert.equal(n, 1);
const options = { env, notify: () => {}, read: async () => sample, fetchPage: assert.fail };

function html(link, id = target.id) {
    const video = { subtitleInfos: [{ LanguageCodeName: 'eng-US', Format: 'webvtt', Url: link }] };
    const state = { __DEFAULT_SCOPE__: { 'webapp.video-detail': { itemInfo: { itemStruct: { id, video } } } } };
    return '<script id="__UNIVERSAL_DATA_FOR_REHYDRATION__">' + JSON.stringify(state) + '</script>';
}

test('GET /v1/tiktok/video/transcript requests only HTML and selected WebVTT with a shared deadline', async t => {
    const link = 'https://v16-webapp.tiktokcdn-eu.com/captions';
    const calls = [];
    t.mock.method(axios, 'get', async (address, config) => {
        calls.push({ address, config });
        return { data: address === url ? html(link) : sample.transcript };
    });
    const q = transcriptTarget({ url, language: 'EN' });
    assert.deepEqual(await readTranscript(q, 'http://proxy.test'), sample);
    assert.deepEqual(calls.map(c => c.address), [url, link]);
    assert.equal(calls[0].config.signal, calls[1].config.signal);
    assert.ok(calls.every(c => !c.config.proxy && c.config.maxRedirects === 0 && c.config.maxContentLength));
    for (const bad of ['https://tiktok.com.example.org/file', 'http://cdn.tiktok.com/file', 'https://localhost/']) {
        assert.throws(() => captionUrl(html(bad), q));
    }
    assert.throws(() => captionUrl(html(link, '123'), q));
    assert.throws(() => captionUrl(html(link), { ...q, language: 'es' }));
});

test('fresh by default, shared duplicates and debit failures', async () => {
    let calls = 0;
    const lookup = createTranscript({ ...options, read: async (_, proxy) => {
        assert.equal(proxy, 'primary');
        calls++;
        return sample;
    } });
    await assert.rejects(lookup(target, () => { throw Error('debit'); }, 1), /debit/);
    const pair = await Promise.all([lookup(target, charge, 1), lookup(target, assert.fail, 1)]);
    assert.deepEqual(pair.map(r => r.credits_charged), [1, 0]);
    await lookup(target, charge, 1);
    assert.equal(calls, 3);
});

test('bad captions fail over in order, cool down independently and hide details in alerts', async () => {
    let now = 0;
    const calls = [], alerts = [];
    const lookup = createTranscript({ env, now: () => now, notify: a => alerts.push(a),
        read: async (_, proxy) => {
            calls.push(proxy);
            if (now && proxy === 'backup') return sample;
            return { ...sample, transcript: '<html>secret</html>' };
        },
        fetchPage: async () => { calls.push('paid'); return { ...sample, success: true }; } });
    for (let i = 0; i < 4; i++) await lookup(target, charge, 1);
    assert.deepEqual(calls, [...Array(3).fill(['primary', 'backup', 'paid']).flat(), 'paid']);
    assert.deepEqual(alerts.map(a => a.stage), ['Decodo', 'Rayobyte']);
    assert.doesNotMatch(JSON.stringify(alerts), /fixture|secret|primary/);
    now = 300001;
    await lookup(target, charge, 1);
    assert.deepEqual(calls.slice(-2), ['primary', 'backup']);
});

test('short links use managed service, AI requires opt-in and missing captions never charge', async t => {
    const short = 'https://vm.tiktok.com/abcd/';
    const lookup = createTranscript({ ...options, read: assert.fail, fetchPage: undefined });
    t.mock.method(axios, 'get', async (address, config) => {
        assert.equal(address, 'https://api.scrapecreators.com' + endpoint);
        assert.deepEqual(config.params, { url: short, language: 'en', use_ai_as_fallback: 'true' });
        return { data: { ...sample, success: true, transcript: 'Hello' } };
    });
    await lookup(transcriptTarget({ url: short, language: 'en', use_ai_as_fallback: 'true' }), charge, 1);
    for (const [raw, statusCode] of [[{ transcript: '' }, 404], [{ id: '1' }, 502], [{ transcript: 'bad' }, 502]]) {
        const fn = createTranscript({ ...options, fetchPage: async () => ({ success: true, ...sample, ...raw }) });
        await assert.rejects(fn(transcriptTarget({ url: short }), assert.fail, 1), { statusCode });
    }
    const cached = createTranscript({ ...options, fetchPage: async () => ({ ...sample, success: true, cached: true }) });
    assert.equal((await cached(transcriptTarget({ url: short }), assert.fail, 1)).credits_charged, 0);
});

test('GET /v1/tiktok/video/transcript HTTP validation, low balance, overload and private responses', async () => {
    const app = express(), costs = [], alerts = [], logs = [];
    let jobs = 0;
    const lookup = createTranscript({ ...options, notify: a => alerts.push(a), runLookup: async task => {
        if (++jobs === 2) throw new ProfileBusyError();
        return task();
    }, read: async q => q.language ? null : sample,
    fetchPage: async () => { throw Object.assign(Error('ScrapeCreators secret'), { code: 'ERR_CANCELED' }); } });
    app.use('/v1', publicApiErrors, universalCacheMiddleware);
    app.get(endpoint, (req, res, next) => { req.user = { credits: Number(req.get('balance')) }; next(); },
        transcript({ lookup, chargeProfile: async (user, cost) => { costs.push(cost); return user.credits - cost; },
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
    for (const bad of [{}, { url: 'https://localhost' }, { url, language: 'english' },
        { url, use_ai_as_fallback: 'yes' }, { url, cache_max_age: '1d' }]) await send(bad, 400);
    await send({ url }, 403, 0);
    assert.equal((await send({ url, use_ai_as_fallback: 'false' }, 200)).transcript, sample.transcript);
    await send({ url }, 503);
    await send({ url, language: 'es' }, 504);
    assert.deepEqual(costs, [1]);
    assert.equal(logs.length, 9);
    assert.deepEqual(alerts.map(a => a.stage), ['Queue', 'Decodo', 'Rayobyte', 'ScrapeCreators', 'Endpoint']);
    assert.doesNotMatch(JSON.stringify([alerts, logs]), /secret|fixture/);
});
