const test = require('node:test');
const assert = require('node:assert/strict');
const { once } = require('node:events');
const express = require('express');
const axios = require('axios');
const { endpoint, createKeywordSearch } = require('./tiktok-keyword');
const { keywordSearch, searchTarget } = require('../tiktok/keyword');
const { ProfileBusyError } = require('./instagram-capacity');
const { publicApiErrors } = require('../utils/public-api-errors');
const { universalCacheMiddleware } = require('../../cacheMiddleware');

const env = { PROXY_URL: 'primary', RAYOBYTE_PROXY_URL: 'backup', SCRAPE_CREATORS_API_KEY: 'fixture' };
const target = searchTarget({ query: 'coffee' });
const video = { id_str: '7072812562194106370', author: { unique_id: 'beans', uid: '123' },
    statistics: { play_count: 0 }, video: {}, debug: 'private' };
const page = { success: true, cursor: 12, search_item_list: [{ aweme_info: video }] };
const options = { env, fetchPage: assert.fail, notify: () => {} };
const charge = cost => assert.equal(cost, 1);

test('GET /v1/tiktok/search/keyword skips configured proxies, groups alerts and pauses after failures', async t => {
    const calls = [], alerts = [];
    let now = 1;
    t.mock.method(axios, 'get', async url => {
        calls.push(url);
        if (now === 1) throw Error('secret');
        return { data: page };
    });
    const lookup = createKeywordSearch({ env, now: () => now, notify: e => alerts.push(e) });
    for (let i = 0; i < 4; i++) await assert.rejects(lookup(target, assert.fail, 1), { statusCode: 502 });
    assert.deepEqual(calls, Array(3).fill('https://api.scrapecreators.com' + endpoint));
    assert.deepEqual(alerts.map(e => e.stage), ['ScrapeCreators', 'Endpoint']);
    assert.doesNotMatch(JSON.stringify(alerts), /coffee|fixture|secret/);
    now += 300001;
    assert.equal((await lookup(target, charge, 1)).data.cursor, 12);
});

test('continuation deduplicates video IDs and stops at a null cursor', async () => {
    const next = { aweme_info: { ...video, id_str: '7072812562194106371' } };
    const lookup = createKeywordSearch({ ...options, fetchPage: async q => q.cursor ?
        { ...page, cursor: null, search_item_list: [next, next] } : page });
    const first = await lookup(target, charge, 1);
    const second = await lookup({ ...target, cursor: String(first.data.cursor) }, charge, 1);
    assert.deepEqual([...first.data.videos, ...second.data.videos].map(v => v.id),
        ['7072812562194106370', '7072812562194106371']);
    assert.equal(second.data.cursor, null);
});

test('managed cursors and filters are forwarded unchanged and never cached on continuation', async t => {
    const q = searchTarget({ query: 'coffee', cursor: 'abc+/=', region: 'ng', date_posted: 'yesterday',
        sort_by: 'most-liked', trim: 'true', cache_max_age: '1d' });
    let calls = 0;
    t.mock.method(axios, 'get', async (url, config) => {
        calls++;
        assert.equal(url, 'https://api.scrapecreators.com' + endpoint);
        const { cache_max_age, ...params } = q;
        assert.deepEqual(config.params, params);
        return { data: { ...page, cursor: null, credits_charged: 7 } };
    });
    const lookup = createKeywordSearch({ env, notify: () => {} });
    for (let i = 0; i < 2; i++) assert.equal((await lookup(q, charge, 1)).data.has_more, false);
    assert.equal(calls, 2);
});

test('bad pages, repeated cursors and incomplete videos are free', async () => {
    for (const raw of ['', { ...page, cursor: 'same' }, { ...page, search_item_list: [] },
        { ...page, search_item_list: [{}] }, { ...page, query: 'other' }]) {
        const lookup = createKeywordSearch({ ...options, fetchPage: async () => raw });
        await assert.rejects(lookup({ ...target, cursor: 'same' }, assert.fail, 1), { statusCode: 502 });
    }
    let calls = 0;
    const lookup = createKeywordSearch({ ...options, fetchPage: async () => ({ ...page, cached: ++calls === 1 }) });
    const q = { ...target, region: 'NG', cache_max_age: '1d' };
    assert.equal((await lookup(q, assert.fail, 1)).credits_charged, 0);
    assert.equal((await lookup(q, charge, 1)).credits_charged, 1);
});

test('cache opt-in isolates all options, coalesces identical work, and waits for debit', async () => {
    let reads = 0;
    const env = { SCRAPE_CREATORS_API_KEY: 'fixture' };
    const lookup = createKeywordSearch({ ...options, env, fetchPage: async () => { reads++; return page; } });
    const cached = { ...target, cache_max_age: '1d' };
    await assert.rejects(lookup(cached, () => { throw Error('debit'); }, 1), /debit/);
    const pair = await Promise.all([lookup(cached, charge, 1), lookup(cached, assert.fail, 2), lookup(target, charge, 1)]);
    assert.deepEqual(pair.map(r => r.credits_charged), [1, 0, 1]);
    assert.equal((await lookup(cached, assert.fail, 1)).credits_charged, 0);
    for (const filter of [{ query: 'Other' }, { region: 'UK' }, { date_posted: 'this-week' }, { trim: 'true' }]) {
        assert.equal((await lookup({ ...cached, ...filter }, charge, 1)).credits_charged, 1);
    }
    await lookup(target, charge, 1);
    assert.equal(reads, 8);
});

test('queue overload skips paid work', async () => {
    const stages = [];
    const lookup = createKeywordSearch({ ...options, notify: e => stages.push(e.stage),
        runLookup: async () => { throw new ProfileBusyError(); } });
    await assert.rejects(lookup(target, assert.fail, 1), ProfileBusyError);
    assert.deepEqual(stages, ['Queue']);
});

test('GET /v1/tiktok/search/keyword HTTP responses, debit, safe validation, ledger and overload', async t => {
    const app = express(), logs = [], costs = [], alerts = [];
    const lookup = createKeywordSearch({ ...options, env: { SCRAPE_CREATORS_API_KEY: 'fixture' }, notify: e => alerts.push(e),
        fetchPage: async input => {
            if (input.cursor === 'busy') throw new ProfileBusyError();
            if (input.cursor === 'broken') throw Error('ScrapeCreators private secret');
            return page;
        } });
    app.use('/v1', publicApiErrors, universalCacheMiddleware);
    app.get(endpoint, (req, res, next) => { req.user = { credits: Number(req.get('balance')) }; next(); },
        keywordSearch({ lookup, chargeProfile: async (user, cost) => { costs.push(cost); return user.credits - cost; },
            logApiRequest: async (_, ...args) => logs.push(args) }));
    const server = app.listen(0, '127.0.0.1');
    t.after(() => server.close());
    await once(server, 'listening');
    const send = async (query, status, balance = 5) => {
        const res = await fetch('http://127.0.0.1:' + server.address().port + endpoint + '?' + query,
            { headers: { balance: String(balance) } });
        assert.equal(res.status, status);
        assert.equal(res.headers.get('cache-control'), 'private, no-store');
        if (status === 503) assert.equal(res.headers.get('retry-after'), '5');
        const body = await res.json();
        if (status !== 200) {
            assert.equal(body.credits_charged, 0);
            assert.doesNotMatch(body.error, /secret|scrapecreators|https:/i);
        }
        return body;
    };
    for (const q of ['', 'query=%20', 'query=a&query=b', 'query=a&region=USA', 'query=a&trim=1',
        'query=a&sort_by=bad', 'query=a&date_posted=today', 'query=a&cache_max_age=2d']) await send(q, 400);
    await send('query=private', 403, 0);
    const first = await send('query=private&cache_max_age=1d', 200);
    assert.equal(first.credits_charged, 1);
    assert.equal(first.credits_remaining, 4);
    assert.equal(first.videos[0].stats.views, 0);
    assert.equal(first.videos[0].stats.likes, null);
    assert.equal(first.videos[0].url, 'https://www.tiktok.com/@beans/video/' + video.id_str);
    assert.doesNotMatch(JSON.stringify(first), /private/);
    const cached = await send('query=private&cache_max_age=1d', 200, 8);
    assert.equal(cached.credits_remaining, 8);
    assert.equal(cached.credits_charged, 0);
    await send('query=private&cursor=busy', 503);
    await send('query=private&cursor=broken', 502);
    assert.deepEqual(costs, [1]);
    assert.equal(logs.length, 13);
    assert.ok(logs.every(entry => entry[0] === endpoint));
    assert.doesNotMatch(JSON.stringify([logs, alerts]), /private|secret/);
});
