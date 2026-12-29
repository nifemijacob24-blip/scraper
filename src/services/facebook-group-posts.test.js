const test = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const { IncomingMessage, ServerResponse } = require('node:http');
const { groupPosts, postsTarget } = require('../facebook/group-posts');
const { createGroupPosts, endpoint } = require('./facebook-group-posts');
const axios = require('axios');
const { publicApiErrors } = require('../utils/public-api-errors');
const { universalCacheMiddleware } = require('../../cacheMiddleware');
const { ProfileBusyError } = require('./instagram-capacity');

const { parsePosts } = require('../scrapers/facebook-group-posts');
const env = { SCRAPE_CREATORS_API_KEY: 'fixture' };
const proxies = { ...env, RAYOBYTE_PROXY_URL: 'primary', PROXY_URL: 'backup' };
const id = '366190054572553';
const url = 'https://www.facebook.com/groups/example';
const target = postsTarget({ group_id: id });
const item = n => ({ id: n, text: 'News', publishTime: 1700000000,
    url: 'https://www.facebook.com/groups/' + id + '/posts/' + n + '/' });
const sample = { success: true, posts: [item('123')], cursor: 'next+1=', debug: 'secret', credits_charged: 8 };
const charge = cost => assert.equal(cost, 1);
const options = { env, notify: () => {} };

function page(label = 'Public', sort = 'CHRONOLOGICAL') {
    const node = { __typename: 'Story', post_id: '123', creation_time: 1700000000, permalink_url: item('123').url,
        comet_sections: { content: { story: { message: { text: 'News' } } } } };
    const fragments = [
        { groupID: id, sorting_setting: sort },
        { id, url, privacy_info: { label: { text: label } }, group_feed: { edges: [{ node: { __typename: 'GroupsSectionHeaderUnit' } }] },
            highlight_units: { edges: [{ node }], page_info: { has_next_page: true, end_cursor: 'wrong' } } },
        { path: ['group', 'group_feed', 'edges', 1], data: { node } },
        { path: ['group', 'group_feed'], data: { page_info: { has_next_page: true, end_cursor: 'next+1=' } } }
    ];
    return fragments.map(x => '<script type="application/json">' + JSON.stringify(x) + '</script>').join('');
}

test('GET /v1/facebook/group/posts skips highlights and forwards the public cursor unchanged', async t => {
    const calls = [];
    t.mock.method(axios, 'get', async (path, config) => {
        calls.push(path);
        if (path.startsWith('https://www.facebook.com/')) {
            assert.equal(config.params.sorting_setting, 'CHRONOLOGICAL');
            return { data: page(), headers: { 'content-type': 'text/html' } };
        }
        assert.equal(config.params.cursor, sample.cursor);
        assert.equal(config.params.group_id, id);
        return { data: { ...sample, posts: [item('124'), item('125')], cursor: null } };
    });
    const lookup = createGroupPosts({ ...options, env: { ...env, PROXY_URL: 'http://proxy.test' } });
    const { data: first } = await lookup(target, charge, 1);
    const { data: last } = await lookup({ ...target, cursor: first.cursor }, charge, 1);
    assert.deepEqual(calls, ['https://www.facebook.com/groups/' + id + '/', 'https://api.scrapecreators.com' + endpoint]);
    assert.deepEqual([...first.posts, ...last.posts].map(x => x.id), ['123', '124', '125']);
    assert.equal(first.posts[0].stats.comments, null);
    assert.equal(last.has_more, false);
    assert.equal(postsTarget({ url, sort_by: 'top_posts' }).sort_by, 'TOP_POSTS');
});

test('private groups stop, missing sort or wrong group fails, listings bypass proxies', async () => {
    let reads = 0;
    const lookup = createGroupPosts({ ...options, env: proxies, read: async () => {
        reads++;
        return parsePosts(page('Private'), target);
    }, fetchPage: async () => sample });
    await assert.rejects(lookup(target, assert.fail, 1), { statusCode: 404 });
    await lookup({ ...target, sort_by: 'CHRONOLOGICAL_LISTINGS' }, charge, 1);
    assert.equal(reads, 1);
    assert.throws(() => parsePosts(page('Public', 'TOP_POSTS'), target));
    assert.throws(() => parsePosts(page(), { ...target, group_id: '99' }));
    const stalled = createGroupPosts({ ...options, fetchPage: async () => sample });
    await assert.rejects(stalled({ ...target, cursor: sample.cursor }, assert.fail, 1), { statusCode: 502 });
});

test('incomplete primary falls through to backup, then managed only when necessary', async () => {
    const calls = [], alerts = [];
    const lookup = createGroupPosts({ env: proxies, notify: e => alerts.push(e), read: async (_, proxy) => {
        calls.push(proxy);
        return calls.length === 2 ? sample : { ...sample, posts: null };
    }, fetchPage: async q => { assert.equal(q.group_id, id); calls.push('managed'); return sample; } });
    await lookup(target, charge, 1);
    await lookup(target, charge, 1);
    assert.deepEqual(calls, ['primary', 'backup', 'primary', 'backup', 'managed']);
    assert.deepEqual(alerts.map(a => a.stage), ['Rayobyte', 'Decodo']);
    assert.ok(alerts.every(a => a.params.platform === 'Facebook'));
    for (const patch of [{ posts: [] }, { posts: [item('1'), item('1')] }, { group_id: '99' }]) {
        const bad = createGroupPosts({ ...options, fetchPage: async () => ({ ...sample, ...patch }) });
        await assert.rejects(bad(target, assert.fail, 1), { statusCode: 502 });
    }
});

test('fresh by default, shared duplicates, failed debit and free provider hits', async () => {
    let calls = 0;
    const lookup = createGroupPosts({ ...options, fetchPage: async () => ({ ...sample, cached: ++calls === 4 }) });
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
    const lookup = createGroupPosts({ env, now: () => now, notify: e => alerts.push(e), fetchPage: async () => {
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

test('GET /v1/facebook/group/posts HTTP validation, low balance, overload, timeout and logging', async () => {
    const app = express(), costs = [], alerts = [], logs = [];
    let jobs = 0;
    const lookup = createGroupPosts({ ...options, notify: a => alerts.push(a), runLookup: async task => {
        if (++jobs === 2) throw new ProfileBusyError();
        return task();
    }, fetchPage: async q => {
        if (q.group_id === '123') throw Object.assign(Error('ScrapeCreators secret'), { code: 'ERR_CANCELED' });
        return sample;
    } });
    app.use('/v1', publicApiErrors, universalCacheMiddleware);
    app.get(endpoint, (req, res, next) => { req.user = { credits: Number(req.get('balance')) }; next(); },
        groupPosts({ lookup, chargeProfile: async (user, cost) => { costs.push(cost); return user.credits - cost; },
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
    for (const bad of [{}, { url, sort_by: 'bad' }, { url, cursor: ' ' }, { group_id: '1.1' }, { url: 'https://www.facebook.com.evil.org/groups/test' },
        { url: url + '/posts/1' }, { url, cache_max_age: '1d' }]) await send(bad, 400);
    await send({ group_id: id }, 403, 0);
    assert.equal((await send({ group_id: id }, 200)).total_returned, 1);
    await send({ group_id: id }, 503);
    await send({ group_id: '123' }, 504);
    assert.deepEqual(costs, [1]);
    assert.equal(logs.length, 11);
    assert.deepEqual(alerts.map(a => a.stage), ['Queue', 'ScrapeCreators', 'Endpoint']);
    assert.doesNotMatch(JSON.stringify([alerts, logs]), /secret|fixture|example|366190054572553/);
});
