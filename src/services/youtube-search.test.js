const test = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const { once } = require('node:events');
const axios = require('axios');
const { youtubeSearch, searchTarget } = require('../youtube/search');
const { decodeCursor } = require('./youtube-cursor');
const { parseItems, searchUrl } = require('../scrapers/youtube-search');
const { createSearchLookup } = require('./youtube-search');
const { ProfileBusyError } = require('./instagram-capacity');
const { publicApiErrors } = require('../utils/public-api-errors');
const { universalCacheMiddleware } = require('../../cacheMiddleware');

const target = searchTarget({ query: 'Example' });
const user = { id: 'one', credits: 5 };
const charge = (account, cost) => account.credits - cost;
const env = { PROXY_URL: 'primary', RAYOBYTE_PROXY_URL: 'backup', GETANYAPI_KEY: 'fixture' };
const item = { channel: 'Example', id: '12345678901', title: 'Sample', views: 0, lengthText: '0:45', publishedTime: '1 day ago' };
const first = { videos: [item], token: 'opaque+/=', version: '2.123' };
const next = { videos: [{ ...item, id: '22345678901' }], token: null };
const lookup = options => createSearchLookup({ env, read: async () => first, fallback: assert.fail, notify: () => {}, ...options });
const resume = continuationToken => ({ ...target, continuationToken, cursor: decodeCursor(continuationToken, target) });

test('only first search pages cache, sort isolates entries and continuations cannot switch queries', async () => {
    let reads = 0;
    const get = lookup({ read: async t => { reads++; return t.cursor ? next : first; } });
    const [result, duplicate] = await Promise.all([get(target, '1d', user, charge), get(target, '1d', user, assert.fail)]);
    assert.equal(result.credits_charged, 1);
    assert.equal(duplicate.credits_charged, 0);
    assert.equal((await get(target, '1d', user, assert.fail)).credits_charged, 0);
    const popular = { ...target, sort: 'popular' };
    await get(popular, '1d', user, charge);
    await get(target, undefined, user, charge);
    const t = resume(result.continuationToken);
    assert.equal(t.cursor.token, first.token);
    for (const other of [popular, searchTarget({ query: 'Other' }), searchTarget({ query: 'Example', region: 'NG' })]) {
        assert.throws(() => decodeCursor(result.continuationToken, other), { statusCode: 400 });
    }
    for (let i = 0; i < 2; i++) {
        const page = await get(t, '1d', user, charge);
        assert.equal(page.videos[0].id, next.videos[0].id);
        assert.equal(page.continuationToken, null);
        assert.equal(page.credits_charged, 1);
    }
    assert.equal(reads, 5);
});

test('repeated boundaries and failed debits never publish results or restart on a paid page', async () => {
    let reads = 0;
    const get = lookup({ read: async () => { reads++; return first; } });
    await assert.rejects(get(target, '1d', user, () => { throw Error('debit'); }), /debit/);
    const result = await get(target, '1d', user, charge);
    await assert.rejects(get(resume(result.continuationToken), '1d', user, assert.fail), { statusCode: 400 });
    await get(target, '1d', user, charge);
    assert.equal(reads, 4);
});

test('both public proxies precede managed lookup, managed cursors stay opaque and provider credits stay private', async t => {
    const calls = [];
    t.mock.method(axios, 'post', async (url, params) => {
        calls.push(params);
        return { status: 200, data: { credits_remaining: 99, cached: !!params.cursor, output: { found: true,
            data: { videos: params.cursor ? next.videos : [{ ...item, debug: 'private' }], nextCursor: params.cursor ? null : first.token } } } };
    });
    const get = createSearchLookup({ env, notify: () => {}, read: async (_, proxy) => {
        calls.push(proxy);
        return { videos: [{}], token: null };
    } });
    const a = await get(target, undefined, user, charge);
    assert.equal(a.credits_remaining, 4);
    assert.equal(a.videos[0].debug, undefined);
    const b = await get(resume(a.continuationToken), '1d', user, assert.fail);
    assert.equal(b.credits_charged, 0);
    assert.deepEqual(calls, ['primary', 'backup', { query: 'Example', sortBy: 'relevance' },
        { query: 'Example', sortBy: 'relevance', cursor: first.token }]);
});

test('search cooldowns and warnings are scoped to the search endpoint', async () => {
    const visits = [], alerts = [];
    const get = lookup({ notify: e => alerts.push(e), read: async (_, proxy) => {
        visits.push(proxy);
        if (proxy === 'primary') throw Error('secret');
        return first;
    } });
    for (let i = 0; i < 4; i++) await get(target, undefined, user, charge);
    assert.deepEqual(visits, ['primary','backup','primary','backup','primary','backup','backup']);
    assert.equal(alerts.length, 3);
    assert.ok(alerts.every(a => a.search && a.stage === 'Decodo'));
    assert.doesNotMatch(JSON.stringify(alerts), /secret/);
});

test('GET /v1/youtube/search validates input, logs once and returns safe HTTP errors', async t => {
    let calls = 0;
    const logs = [];
    const app = express();
    const endpoint = '/v1/youtube/search';
    app.use('/v1', publicApiErrors, universalCacheMiddleware);
    const get = lookup({ env: { PROXY_URL: 'primary' }, read: async input => {
        calls++;
        if (input.sort === 'popular') throw new ProfileBusyError();
        if (input.type === 'channel') throw Error('secret https://private.test');
        return input.cursor ? next : first;
    } });
    app.get(endpoint, (req, res, next) => { req.user = { credits: Number(req.get('balance')), id: 'one' }; next(); },
        youtubeSearch({ lookup: get, chargeProfile: charge,
            logApiRequest: async (_, ...args) => logs.push(args) }));
    const server = app.listen(0, '127.0.0.1');
    t.after(() => server.close());
    await once(server, 'listening');
    const send = async (query, status, balance = 5) => {
        const res = await fetch('http://127.0.0.1:' + server.address().port + endpoint + '?' + query, { headers: { balance: String(balance) } });
        assert.equal(res.status, status);
        assert.equal(res.headers.get('cache-control'), 'private, no-store');
        if (status === 503) assert.equal(res.headers.get('retry-after'), '5');
        const body = await res.json();
        if (status !== 200) {
            assert.equal(body.credits_charged, 0);
            assert.doesNotMatch(body.error, /secret|https:/);
        }
        return body;
    };
    for (const query of ['', 'query=Example&sortBy=bad', 'query=Example&cursor=!', 'query=Example&includeExtras=bad',
        'channelId=invalid', 'query=Example&cache_max_age=4d']) await send(query, 400);
    await send('query=Example', 403, 0);
    assert.equal(calls, 0);
    const a = await send('query=Example', 200);
    assert.equal(a.found, true);
    assert.equal(a.credits_remaining, 4);
    assert.equal((await send('query=Example&cursor=' + a.continuationToken, 200)).videos[0].id, next.videos[0].id);
    await send('query=Example&sortBy=popular', 503);
    await send('query=Example&type=channel', 502);
    assert.equal(logs.length, 11);
    assert.ok(logs.every(entry => entry[0] === endpoint));
    assert.doesNotMatch(JSON.stringify(logs), /ytq1/);
});

test('search validates options, encodes combinations and extracts live, regular and empty results', () => {
    for (const option of [{ query: ' ' }, { sortBy: 'bad' }, { uploadDate: 'bad' }, { type: 'bad' },
        { duration: 'bad' }, { region: '!' }, { includeExtras: ['true'] }]) {
        assert.throws(() => searchTarget({ query: 'Example', ...option }));
    }
    const filtered = searchTarget({ query: 'a & b', type: 'video', region: 'ng', duration: 'long',
        sortBy: 'popular', uploadDate: 'year' });
    const url = new URL(searchUrl(filtered));
    assert.equal(url.searchParams.get('search_query'), 'a & b');
    assert.equal(url.searchParams.get('gl'), 'NG');
    assert.deepEqual([...Buffer.from(url.searchParams.get('sp'), 'base64')], [8,3,18,6,8,5,16,1,24,2]);
    const videoRenderer = { videoId: item.id, title: { simpleText: item.title }, ownerText: { simpleText: 'NASA' },
        lengthText: { simpleText: '3:33' }, descriptionSnippet: { simpleText: 'Space' } };
    const live = { ...videoRenderer, videoId: next.videos[0].id, lengthText: null,
        badges: [{ metadataBadgeRenderer: { style: 'BADGE_STYLE_TYPE_LIVE_NOW' } }] };
    const data = parseItems([{ itemSectionRenderer: { contents: [{ videoRenderer }, { videoRenderer: live }] } }],
        '2.1', { ...target, includeExtras: true });
    assert.equal(data.lives[0].views, null);
    assert.equal(data.videos[0].description, 'Space');
    assert.equal(parseItems([{ backgroundPromoRenderer: { title: { simpleText: 'No results found' } } }], '2', target).videos.length, 0);
    assert.throws(() => parseItems([], '2', target));
    assert.throws(() => parseItems([{ videoRenderer: {} }], '2', target));
    assert.throws(() => parseItems([{ videoRenderer }], '2', { ...target, type: 'shorts' }));
});

test('filtered search never falls back to a provider without matching options', async () => {
    let managed = 0;
    const get = lookup({ read: async () => { throw Error('private'); }, fallback: () => { managed++; } });
    await assert.rejects(get(searchTarget({ query: 'Example', region: 'NG' }), undefined, user, assert.fail));
    assert.equal(managed, 0);
});

test('a continuation drops only the repeated boundary and preserves the next result', async () => {
    const get = lookup({ read: async t => t.cursor ? { videos: [item, ...next.videos], token: null } : first });
    const result = await get(target, undefined, user, charge);
    const page = await get(resume(result.continuationToken), undefined, user, charge);
    assert.deepEqual(page.videos, next.videos);
});
