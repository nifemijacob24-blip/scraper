const test = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const axios = require('axios');
const { once } = require('node:events');
const { channelDetails } = require('../youtube/channel');
const { parseTarget } = require('../scrapers/youtube');
const { firstPage, normalizeLives } = require('../scrapers/youtube-channel-lives');
const { createLivesLookup } = require('./youtube-channel-lives');
const { decodeCursor } = require('./youtube-cursor');
const { ProfileBusyError } = require('./instagram-capacity');
const { publicApiErrors } = require('../utils/public-api-errors');
const { universalCacheMiddleware } = require('../../cacheMiddleware');
const target = { ...parseTarget({ handle: 'Example' }), lives: true };
const channel = { id: 'UC' + 'A'.repeat(22), title: 'Example', handle: 'Example', channelUrl: 'https://www.youtube.com/@Example' };
const item = { id: 'a1234567890', title: 'Stream', type: 'live', lengthText: 'LIVE', viewCountText: '15 watching' };
const page = { lives: [item], token: 'opaque+/=', version: '2.123', channel };
const next = { ...page, lives: [{ ...item, id: 'b9876543210' }], token: null };
const env = { PROXY_URL: 'primary', RAYOBYTE_PROXY_URL: 'backup', SCRAPE_CREATORS_API_KEY: 'fixture' };
const user = { id: 'one', credits: 5 };
const debit = (account, amount) => account.credits - amount;
const fixture = options => createLivesLookup({ env, read: async () => page, fallback: assert.fail, notify: () => {}, ...options });
const resume = continuationToken => ({ ...target, continuationToken, cursor: decodeCursor(continuationToken, target) });
function html(items, title = 'Live') {
    const data = { metadata: { channelMetadataRenderer: {
        externalId: channel.id, title: channel.title, vanityChannelUrl: channel.channelUrl
    } }, contents: { twoColumnBrowseResultsRenderer: { tabs: [{ tabRenderer: {
        selected: true, title, content: { richGridRenderer: { contents: items } }
    } }] } } };
    return '<script>{"INNERTUBE_CLIENT_VERSION":"2.123"}</script><script>var ytInitialData = ' + JSON.stringify(data) + ';</script>';
}

test('GET /v1/youtube/channel/lives distinguishes scheduled streams, current audiences and replay views', () => {
    function card(id, label, parts) {
        return { richItemRenderer: { content: { lockupViewModel: {
            contentId: id, contentType: 'LOCKUP_CONTENT_TYPE_VIDEO',
            contentImage: { thumbnailBadgeViewModel: { text: label } },
            metadata: { lockupMetadataViewModel: { title: { content: 'NASA' },
                metadata: { contentMetadataViewModel: { metadataRows: [{ metadataParts: parts }] } } } }
        } } } };
    }
    const items = [
        card('11111111111', 'Upcoming', [{ text: { content: '14 waiting' } }, { text: { content: 'Scheduled for 12/21/26' } }]),
        card('22222222222', 'LIVE', [{ text: { content: '86 watching' } }]),
        card('33333333333', '1:01:45', [{ text: { content: '131K' }, accessibilityLabel: '131 thousand views' },
            { text: { content: 'Streamed 1mo ago' } }]),
        card('44444444444', 'LIVE', []),
        { continuationItemRenderer: { continuationCommand: { token: 'opaque' } } }
    ];
    const result = normalizeLives(firstPage(html(items), target), target, false);
    assert.equal(result.token, 'opaque');
    assert.deepEqual(result.lives.map(v => v.viewCountInt), [14, 86, 131000, null]);
    assert.deepEqual(result.lives.map(v => v.lengthSeconds), [null, null, 3705, null]);
    assert.equal(result.lives[2].publishedTimeText, 'Streamed 1mo ago');
    assert.equal(result.lives[0].publishedTime, null);
    assert.equal(result.lives[1].channel.handle, 'Example');
    assert.throws(() => firstPage(html(items, 'Videos'), target));
    assert.throws(() => firstPage(html(items), { ...target, value: '@Another' }));
    assert.throws(() => firstPage(html([]), target));
    assert.deepEqual(firstPage(html([{ messageRenderer: { text: 'No live streams' } }]), target).lives, []);
});

test('partial data triggers backup and stage-specific warnings with independent cooldowns', async () => {
    const calls = [], alerts = [];
    const get = fixture({ notify: e => alerts.push(e), read: async (_, proxy) => {
        calls.push(proxy);
        return proxy === 'primary' ? { ...page, lives: [{}] } : page;
    } });
    for (let i = 0; i < 4; i++) assert.equal((await get(target, undefined, user, debit)).credits_charged, 1);
    assert.deepEqual(calls, ['primary', 'backup', 'primary', 'backup', 'primary', 'backup', 'backup']);
    assert.equal(alerts.length, 3);
    assert.ok(alerts.every(a => a.stage === 'Decodo' && a.lives && !a.videos));
});
test('first-page caching, simultaneous duplicates, failed debits and paid fresh continuations', async () => {
    let calls = 0;
    const get = fixture({ read: async t => { calls++; return t.cursor ? next : page; } });
    await assert.rejects(get(target, '1d', user, () => { throw Error('debit'); }), /debit/);
    const [a, b] = await Promise.all([get(target, '1d', user, debit), get(target, '1d', user, assert.fail)]);
    assert.equal(a.credits_remaining, 4);
    assert.equal(b.credits_charged, 0);
    assert.equal((await get(target, '1d', user, assert.fail)).credits_charged, 0);
    await get(target, undefined, user, debit);
    for (let i = 0; i < 2; i++) {
        const result = await get(resume(a.continuationToken), '1d', user, debit);
        assert.equal(result.credits_charged, 1);
        assert.equal(result.continuationToken, null);
        assert.equal(result.lives[0].id, next.lives[0].id);
    }
    assert.equal(calls, 5);
    assert.throws(() => decodeCursor(a.continuationToken, { ...target, lives: false, sort: 'latest' }));
    assert.throws(() => decodeCursor(a.continuationToken, { ...target, lives: false, playlists: true }));
    assert.throws(() => decodeCursor(a.continuationToken, { ...target, value: '@Other' }));
    await assert.rejects(fixture()(resume(a.continuationToken), undefined, user, assert.fail), { statusCode: 400 });
});
test('managed provider is last, opaque cursors remain on source and cache hits are free', async t => {
    const calls = [];
    t.mock.method(axios, 'get', async (url, { params }) => {
        assert.equal(url, 'https://api.scrapecreators.com/v1/youtube/channel/lives');
        calls.push(params);
        const current = params.continuationToken ? next : page;
        return { status: 200, data: { success: true, credits_remaining: 1234, credits_charged: current === next ? 0 : 7,
            lives: current.lives.map(p => ({ ...p, channel, secret: 'private' })), continuationToken: current.token } };
    });
    const get = createLivesLookup({ env, notify: () => {}, read: async (_, proxy) => { calls.push(proxy); throw Error('offline'); } });
    const a = await get(target, undefined, user, debit);
    assert.equal(a.credits_remaining, 4);
    assert.equal(a.lives[0].secret, undefined);
    assert.equal(a.lives[0].viewCountInt, 15);
    assert.equal(a.lives[0].type, 'live');
    const b = await get(resume(a.continuationToken), '3d', user, assert.fail);
    assert.equal(b.credits_charged, 0);
    assert.deepEqual(calls, ['primary', 'backup', { handle: '@Example' }, { handle: '@Example', continuationToken: page.token }]);
});
test('GET /v1/youtube/channel/lives validates HTTP requests, protects balances and never logs cursors', async t => {
    const app = express();
    const endpoint = '/v1/youtube/channel/lives';
    const logs = [];
    let attempts = 0;
    const lookup = fixture({ env: { PROXY_URL: 'primary' }, read: async input => {
        attempts++;
        if (input.value === '@Busy') throw new ProfileBusyError();
        if (input.value === '@Broken') throw Error('https://private.test');
        return input.cursor ? next : page;
    } });
    app.use('/v1', publicApiErrors, universalCacheMiddleware);
    app.get(endpoint, (req, res, next) => { req.user = { id: 'one', credits: Number(req.get('balance')) }; next(); },
        channelDetails({ lives: true, lookup, chargeProfile: debit, logApiRequest: async (_, ...args) => logs.push(args) }));
    const server = app.listen(0, '127.0.0.1');
    t.after(() => server.close());
    await once(server, 'listening');
    async function send(query, status, balance = 1) {
        const res = await fetch('http://127.0.0.1:' + server.address().port + endpoint + '?' + query, { headers: { balance: String(balance) } });
        assert.equal(res.status, status);
        assert.equal(res.headers.get('cache-control'), 'private, no-store');
        if (status === 503) assert.equal(res.headers.get('retry-after'), '5');
        const body = await res.json();
        if (status !== 200) {
            assert.equal(body.credits_charged, 0);
            assert.doesNotMatch(body.error, /private|https|ScrapeCreators/i);
        }
        return body;
    }
    for (const query of ['', 'channelId=xxx', 'handle=Example&cursor=!', 'handle=Example&cache_max_age=2d']) await send(query, 400);
    await send('handle=Example', 403, 0);
    assert.equal(attempts, 0);
    const a = await send('handle=Example&cache_max_age=1d', 200);
    assert.equal(a.credits_remaining, 0);
    assert.equal(a.lives.length, 1);
    assert.equal((await send('handle=Example&cache_max_age=1d', 200, 9)).credits_remaining, 9);
    assert.equal((await send('handle=Example&cursor=' + a.continuationToken, 200)).continuationToken, null);
    await send('handle=Busy', 503);
    await send('handle=Broken', 502);
    assert.equal(logs.length, 10);
    assert.ok(logs.every(entry => entry[0] === endpoint));
    assert.doesNotMatch(JSON.stringify(logs), /ytl1/);
});
