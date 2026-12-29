const test = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const { IncomingMessage, ServerResponse } = require('node:http');
const { postComments, commentsTarget } = require('../facebook/post-comments');
const { createComments, endpoint } = require('./facebook-post-comments');
const axios = require('axios');
const { publicApiErrors } = require('../utils/public-api-errors');
const { universalCacheMiddleware } = require('../../cacheMiddleware');
const { ProfileBusyError } = require('./instagram-capacity');

const { parseComments } = require('../scrapers/facebook-post-comments');
const env = { SCRAPE_CREATORS_API_KEY: 'fixture' };
const proxies = { ...env, RAYOBYTE_PROXY_URL: 'primary', PROXY_URL: 'backup' };
const url = 'https://www.facebook.com/example/posts/12345';
const target = commentsTarget({ url });
const item = id => ({ id, text: 'Comment', created_at: '2026-01-01T00:00:00.000Z', reply_count: 0 });
const sample = { success: true, comments: [item('first')], has_next_page: true, cursor: 'next+1=', debug: 'secret', credits_charged: 8 };
const charge = cost => assert.equal(cost, 1);
const options = { env, notify: () => {} };

function page(token = 'RANKED_FILTERED_INTENT_V1') {
    const node = { __typename: 'Comment', depth: 0, created_time: 1700000000, id: 'first',
        body: { text: 'Public' }, author: { name: 'Test' }, feedback: { replies_fields: { total_count: 0 },
            top_reactions: { edges: [{ node: { id: '1635855486666999' }, reaction_count: 1 }] } } };
    const feedback = { id: 'feedback', comment_rendering_instance_for_feed_location: {
        selected_intent: { intent_token: token }, comments: { edges: [{ node }],
            page_info: { has_next_page: true, end_cursor: sample.cursor } } } };
    const feedback_context = { feedback_target_with_context: { comment_list_renderer: { feedback } } };
    const story = { permalink_url: url, feedback: { id: 'feedback' },
        comet_sections: { feedback: { story: { story_ufi_container: { story: { feedback_context } } } } } };
    return '<script type="application/json">' + JSON.stringify({ __bbox: { result: { data: { node_v2: story } } } }) + '</script>';
}

test('GET /v1/facebook/post/comments uses the matching public story and continues its exact cursor', async t => {
    const calls = [];
    t.mock.method(axios, 'get', async (path, config) => {
        calls.push(path);
        if (path === url) {
            assert.equal(config.proxy, false);
            assert.equal(config.maxRedirects, 0);
            return { data: page(), headers: { 'content-type': 'text/html' } };
        }
        assert.equal(config.params.cursor, sample.cursor);
        assert.equal(config.params.sort, 'most_relevant');
        return { data: { ...sample, comments: [item('second')], cursor: null, has_next_page: false } };
    });
    const lookup = createComments({ ...options, env: { ...env, PROXY_URL: 'http://proxy.test' } });
    const { data: first } = await lookup(target, charge, 1);
    const { data: last } = await lookup({ ...target, cursor: first.cursor }, charge, 1);
    assert.deepEqual(calls, [url, 'https://api.scrapecreators.com' + endpoint]);
    assert.deepEqual([...first.comments, ...last.comments].map(x => x.id), ['first', 'second']);
    assert.equal(first.comments[0].stats.reactions_breakdown.like, 1);
    assert.equal(first.comments[0].stats.replies, 0);
    assert.equal(last.comments[0].stats.total_reactions, null);
    assert.equal(last.has_more, false);
});

test('rejects other posts and wrong views, skips proxies for reels and feedback IDs', async () => {
    assert.throws(() => parseComments(page(), { ...target, url: url + '9' }));
    assert.throws(() => parseComments(page(), { ...target, sort: 'all' }));
    assert.throws(() => parseComments('<title>Login</title>', target));
    assert.equal(parseComments(page('CHRONOLOGICAL_UNFILTERED_INTENT_V1'), { ...target, sort: 'all' }).comments.length, 1);
    const calls = [];
    const lookup = createComments({ env: proxies, notify: () => {}, read: async () => { calls.push('proxy'); },
        fetchPage: async q => { calls.push(q.feedback_id || q.url); return sample; } });
    const reel = 'https://www.facebook.com/reel/123';
    await lookup(commentsTarget({ url: reel }), charge, 1);
    await lookup(commentsTarget({ url, feedback_id: 'ZmVlZGJhY2s6MTIz' }), charge, 1);
    assert.deepEqual(calls, [reel, 'ZmVlZGJhY2s6MTIz']);
    const watch = 'https://www.facebook.com/watch?v=123';
    assert.equal(commentsTarget({ url: watch + '&tracking=test' }).url, watch);
    await assert.rejects(lookup({ ...target, cursor: sample.cursor }, assert.fail, 1), { statusCode: 502 });
});

test('incomplete primary falls through to backup, then managed only when necessary', async () => {
    const calls = [], alerts = [];
    const lookup = createComments({ env: proxies, notify: e => alerts.push(e), read: async (_, proxy) => {
        calls.push(proxy);
        return calls.length === 2 ? sample : { ...sample, comments: null };
    }, fetchPage: async q => { assert.equal(q.url, url); calls.push('managed'); return sample; } });
    await lookup(target, charge, 1);
    await lookup(target, charge, 1);
    assert.deepEqual(calls, ['primary', 'backup', 'primary', 'backup', 'managed']);
    assert.deepEqual(alerts.map(a => a.stage), ['Rayobyte', 'Decodo']);
    assert.ok(alerts.every(a => a.params.platform === 'Facebook'));
    for (const patch of [{ comments: [] }, { comments: [item('1'), item('1')] }, { comments: [{}] }]) {
        const bad = createComments({ ...options, fetchPage: async () => ({ ...sample, ...patch }) });
        await assert.rejects(bad(target, assert.fail, 1), { statusCode: 502 });
    }
});

test('fresh by default, shared duplicates, failed debit and free provider hits', async () => {
    let calls = 0;
    const lookup = createComments({ ...options, fetchPage: async () => ({ ...sample, cached: ++calls === 4 }) });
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
    const lookup = createComments({ env, now: () => now, notify: e => alerts.push(e), fetchPage: async () => {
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

test('GET /v1/facebook/post/comments HTTP validation, low balance, overload, timeout and logging', async () => {
    const app = express(), costs = [], alerts = [], logs = [];
    let jobs = 0;
    const lookup = createComments({ ...options, notify: a => alerts.push(a), runLookup: async task => {
        if (++jobs === 2) throw new ProfileBusyError();
        return task();
    }, fetchPage: async q => {
        if (q.feedback_id === '123') throw Object.assign(Error('ScrapeCreators secret'), { code: 'ERR_CANCELED' });
        return sample;
    } });
    app.use('/v1', publicApiErrors, universalCacheMiddleware);
    app.get(endpoint, (req, res, next) => { req.user = { credits: Number(req.get('balance')) }; next(); },
        postComments({ lookup, chargeProfile: async (user, cost) => { costs.push(cost); return user.credits - cost; },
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
    for (const bad of [{}, { feedback_id: ' ' }, { url: 'https://www.facebook.com.evil.org/posts/123' },
        { url, sort: 'bad' }, { url, cursor: '' }, { url, cache_max_age: '1d' }]) await send(bad, 400);
    await send({ url }, 403, 0);
    assert.equal((await send({ url }, 200)).total_returned, 1);
    await send({ url }, 503);
    await send({ feedback_id: '123' }, 504);
    assert.deepEqual(costs, [1]);
    assert.equal(logs.length, 10);
    assert.deepEqual(alerts.map(a => a.stage), ['Queue', 'ScrapeCreators', 'Endpoint']);
    assert.doesNotMatch(JSON.stringify([alerts, logs]), /secret|fixture|example/);
});
