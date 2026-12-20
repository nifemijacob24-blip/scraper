const test = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const { once } = require('node:events');
const axios = require('axios');
const { channelDetails } = require('../youtube/channel');
const { parseTarget } = require('../scrapers/youtube');
const { firstPage } = require('../scrapers/youtube-channel-videos');
const { createVideosLookup, decodeCursor } = require('./youtube-channel-videos');
const { ProfileBusyError } = require('./instagram-capacity');
const { publicApiErrors } = require('../utils/public-api-errors');
const { universalCacheMiddleware } = require('../../cacheMiddleware');

const target = { ...parseTarget({ handle: 'Example' }), sort: 'latest' };
const user = { id: 'one', credits: 5 };
const charge = (account, cost) => account.credits - cost;
const env = { PROXY_URL: 'primary', RAYOBYTE_PROXY_URL: 'backup', GETANYAPI_KEY: 'fixture' };
const item = { id: '12345678901', title: 'Sample', views: 0, lengthText: '0:45', publishedTime: '1 day ago' };
const first = { videos: [item], token: 'opaque+/=', version: '2.123' };
const next = { videos: [{ ...item, id: '22345678901' }], token: null };
const lookup = options => createVideosLookup({ env, read: async () => first, fallback: assert.fail, notify: () => {}, ...options });
const resume = continuationToken => ({ ...target, continuationToken, cursor: decodeCursor(continuationToken, target) });

function html(contents, header) {
    const grid = { contents, header };
    const tabRenderer = { title: 'Videos', selected: true, content: { richGridRenderer: grid } };
    const data = {
        metadata: { channelMetadataRenderer: { externalId: 'UC' + 'a'.repeat(22), vanityChannelUrl: 'https://www.youtube.com/@Example' } },
        contents: { twoColumnBrowseResultsRenderer: { tabs: [{ tabRenderer }] } }
    };
    return '<script>{"INNERTUBE_CLIENT_VERSION":"2.123"}</script><script>var ytInitialData = ' + JSON.stringify(data) + ';</script>';
}

test('GET /v1/youtube/channel/videos reads public metadata, sort commands and explicit empty feeds', () => {
    const metadataRows = [{ metadataParts: [
        { text: { content: '1.2M' }, accessibilityLabel: '1.2 million views' },
        { text: { content: '2d ago' }, accessibilityLabel: '2 days ago' }
    ] }];
    const model = { contentId: item.id, contentImage: { thumbnailBadgeViewModel: { text: '1:23' } },
        metadata: { lockupMetadataViewModel: { title: { content: 'Test' }, metadata: { contentMetadataViewModel: { metadataRows } } } } };
    const contents = [{ richItemRenderer: { content: { lockupViewModel: model } } },
        { continuationItemRenderer: { continuationCommand: { token: 'opaque' } } }];
    const page = firstPage(html(contents), target);
    assert.equal(page.videos[0].views, 1200000);
    assert.equal(page.videos[0].publishedTime, '2 days ago');
    assert.equal(page.token, 'opaque');
    const header = { chipBarViewModel: { chips: [{ chipViewModel: { text: 'Popular', continuationCommand: { token: 'sort' } } }] } };
    assert.equal(firstPage(html(contents, header), { ...target, sort: 'popular' }).sortToken, 'sort');
    assert.throws(() => firstPage(html(contents), { ...target, value: '@Other' }));
    assert.throws(() => firstPage(html([]), target));
    assert.throws(() => firstPage(html([{}]), target));
    assert.deepEqual(firstPage(html([{ messageRenderer: { text: 'No videos' } }]), target).videos, []);
});

test('only first videos pages cache, sort isolates entries and continuations cannot switch channels', async () => {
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
    for (const other of [popular, { ...target, value: '@Other' }]) {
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
    const get = createVideosLookup({ env, notify: () => {}, read: async (_, proxy) => {
        calls.push(proxy);
        return { videos: [{}], token: null };
    } });
    const a = await get(target, undefined, user, charge);
    assert.equal(a.credits_remaining, 4);
    assert.equal(a.videos[0].debug, undefined);
    const b = await get(resume(a.continuationToken), '1d', user, assert.fail);
    assert.equal(b.credits_charged, 0);
    assert.deepEqual(calls, ['primary', 'backup', { handle: '@Example', sort: 'latest' },
        { handle: '@Example', sort: 'latest', cursor: first.token }]);
});

test('video cooldowns and warnings are scoped to the video endpoint', async () => {
    const visits = [], alerts = [];
    const get = lookup({ notify: e => alerts.push(e), read: async (_, proxy) => {
        visits.push(proxy);
        if (proxy === 'primary') throw Error('secret');
        return first;
    } });
    for (let i = 0; i < 4; i++) await get(target, undefined, user, charge);
    assert.deepEqual(visits, ['primary','backup','primary','backup','primary','backup','backup']);
    assert.equal(alerts.length, 3);
    assert.ok(alerts.every(a => a.videos && a.stage === 'Decodo'));
    assert.doesNotMatch(JSON.stringify(alerts), /secret/);
});

test('GET /v1/youtube/channel/videos validates input, logs once and returns safe HTTP errors', async t => {
    let calls = 0;
    const logs = [];
    const app = express();
    const endpoint = '/v1/youtube/channel/videos';
    app.use('/v1', publicApiErrors, universalCacheMiddleware);
    const get = lookup({ env: { PROXY_URL: 'primary' }, read: async input => {
        calls++;
        if (input.sort === 'popular') throw new ProfileBusyError();
        if (input.sort === 'oldest') throw Error('secret https://private.test');
        return input.cursor ? next : first;
    } });
    app.get(endpoint, (req, res, next) => { req.user = { credits: Number(req.get('balance')), id: 'one' }; next(); },
        channelDetails({ videos: true, lookup: get, chargeProfile: charge,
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
    for (const query of ['', 'handle=Example&sort=bad', 'handle=Example&cursor=!', 'handle=Example&includeExtras=bad',
        'channelId=invalid', 'handle=Example&cache_max_age=4d']) await send(query, 400);
    await send('handle=Example', 403, 0);
    assert.equal(calls, 0);
    const a = await send('handle=Example', 200);
    assert.equal(a.found, true);
    assert.equal(a.credits_remaining, 4);
    assert.equal((await send('handle=Example&cursor=' + a.continuationToken, 200)).videos[0].id, next.videos[0].id);
    await send('handle=Example&sort=popular', 503);
    await send('handle=Example&sort=oldest', 502);
    assert.equal(logs.length, 11);
    assert.ok(logs.every(entry => entry[0] === endpoint));
    assert.doesNotMatch(JSON.stringify(logs), /ytv1/);
});
