const test = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const { IncomingMessage, ServerResponse } = require('node:http');
const { post, postTarget } = require('../linkedin/post');
const { createPost, endpoint } = require('./linkedin-post');
const axios = require('axios');
const { publicApiErrors } = require('../utils/public-api-errors');
const { universalCacheMiddleware } = require('../../cacheMiddleware');
const { ProfileBusyError } = require('./instagram-capacity');

const { parsePost } = require('../scrapers/linkedin-post');
const env = { SCRAPE_CREATORS_API_KEY: 'fixture' };
const proxies = { ...env, RAYOBYTE_PROXY_URL: 'primary', PROXY_URL: 'backup' };
const url = 'https://www.linkedin.com/posts/example_demo-activity-7540794820794105857-AbC';
const target = postTarget({ url });
const sample = { success: true, author: { name: 'Demo' }, description: 'Update', datePublished: '2026-12-21T15:06:26Z',
    url, credits_charged: 7, credits_remaining: 9999, debug: 'secret' };
const charge = cost => assert.equal(cost, 1);
const options = { env, notify: () => {} };
const html = (node, extra = '') => '<link rel="canonical" href="' + (node.url || node['@id']) +
    '"><script type="application/ld+json">' + JSON.stringify(node) + '</script>' + extra;

test('GET /v1/linkedin/post validates public posts, comments and exact activity IDs', async t => {
    const node = { '@type': 'SocialMediaPosting', '@id': url, author: sample.author, text: 'News',
        datePublished: sample.datePublished, commentCount: 0, comment: [{ author: { name: 'Reader' }, text: 'Hello' }] };
    assert.deepEqual(postTarget({ url: url + '/?tracking=secret' }), target);
    assert.throws(() => parsePost('<title>Login</title>', target));
    assert.throws(() => parsePost(html(node), { url: url.replace('5857', '5858') }));
    assert.throws(() => parsePost(html({ ...node, isAccessibleForFree: false }), target));
    t.mock.method(axios, 'get', async (path, config) => {
        assert.equal(path, url);
        assert.equal(config.maxRedirects, 0);
        assert.equal(config.proxy, false);
        return { data: html(node), headers: { 'content-type': 'text/html' } };
    });
    const lookup = createPost({ ...options, env: { PROXY_URL: 'http://proxy.test' }, fetchPage: assert.fail });
    const { data } = await lookup(target, charge, 1);
    assert.deepEqual(data.stats, { likes: null, comments: 0 });
    assert.equal(data.comments[0].author, 'Reader');
    assert.equal(data.author.followers, null);
    assert.equal(data.text, 'News');
});

test('feed URLs verify the video ID and only use Decodo, Pulse extracts public article text', async () => {
    const feed = postTarget({ url: 'https://www.linkedin.com/feed/update/urn:li:activity:7540794820794105857/' });
    const video = { '@type': 'VideoObject', '@id': url, creator: sample.author, description: 'Clip' };
    assert.equal(parsePost(html(video), feed).description, 'Clip');
    const calls = [];
    const lookup = createPost({ env: proxies, notify: () => {}, read: async (_, proxy) => {
        calls.push(proxy);
        throw Error('blocked');
    }, fetchPage: async () => sample });
    await lookup(feed, charge, 1);
    assert.deepEqual(calls, ['backup']);
    const article = { '@type': 'Article', url: 'https://www.linkedin.com/pulse/example-title', author: sample.author };
    const body = '<div class="article-main__content"><p>Body</p></div>';
    assert.equal(parsePost(html(article, body), article).description, 'Body');
});

test('incomplete primary falls through to backup, then managed only when necessary', async () => {
    const calls = [], alerts = [];
    const lookup = createPost({ env: proxies, notify: e => alerts.push(e), read: async (_, proxy) => {
        calls.push(proxy);
        return calls.length === 2 ? sample : { ...sample, description: null };
    }, fetchPage: async q => { assert.equal(q.url, target.url); calls.push('managed'); return sample; } });
    await lookup(target, charge, 1);
    await lookup(target, charge, 1);
    assert.deepEqual(calls, ['primary', 'backup', 'primary', 'backup', 'managed']);
    assert.deepEqual(alerts.map(a => a.stage), ['Rayobyte', 'Decodo']);
    assert.ok(alerts.every(a => a.params.platform === 'LinkedIn'));
    for (const patch of [{ description: null }, { url: 'https://www.linkedin.com/in/other' }, { author: null }]) {
        const bad = createPost({ ...options, fetchPage: async () => ({ ...sample, ...patch }) });
        await assert.rejects(bad(target, assert.fail, 1), { statusCode: 502 });
    }
});

test('fresh by default, shared duplicates, failed debit and free provider hits', async () => {
    let calls = 0;
    const lookup = createPost({ ...options, fetchPage: async () => ({ ...sample, cached: ++calls === 4 }) });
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

test('GET /v1/linkedin/post HTTP validation, low balance, overload, timeout and logging', async () => {
    const app = express(), costs = [], alerts = [], logs = [];
    let jobs = 0;
    const lookup = createPost({ ...options, notify: a => alerts.push(a), runLookup: async task => {
        if (++jobs === 2) throw new ProfileBusyError();
        return task();
    }, fetchPage: async q => {
        if (q.url.endsWith('/timeout')) throw Object.assign(Error('ScrapeCreators secret'), { code: 'ERR_CANCELED' });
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
    for (const bad of [{}, { url: 'bad' }, { url: 'https://www.linkedin.com.evil.org/pulse/title' },
        { url, cache_max_age: '1d' }]) await send(bad, 400);
    await send(target, 403, 0);
    assert.equal((await send(target, 200)).text, 'Update');
    await send(target, 503);
    await send({ url: 'https://www.linkedin.com/pulse/timeout' }, 504);
    assert.deepEqual(costs, [1]);
    assert.equal(logs.length, 8);
    assert.deepEqual(alerts.map(a => a.stage), ['Queue', 'ScrapeCreators', 'Endpoint']);
    assert.doesNotMatch(JSON.stringify([alerts, logs]), /secret|fixture|example/);
});
