const test = require('node:test');
const assert = require('node:assert/strict');
const { once } = require('node:events');
const express = require('express');
const axios = require('axios');
const { videoComments, commentTarget } = require('../youtube/video-comments');
const { createCommentsLookup } = require('./youtube-video-comments');
const { readComments, normalizeComments, disabled } = require('../scrapers/youtube-video-comments');
const { decodeCursor } = require('./youtube-cursor');
const { ProfileBusyError } = require('./instagram-capacity');
const { publicApiErrors } = require('../utils/public-api-errors');
const { universalCacheMiddleware } = require('../../cacheMiddleware');

const url = 'https://youtu.be/arj7oStGLkU';
const target = commentTarget(url);
const user = { id: 'one', credits: 201 };
const charge = (account, cost) => account.credits - cost;
const env = { PROXY_URL: 'primary', RAYOBYTE_PROXY_URL: 'backup', SCRAPE_CREATORS_API_KEY: 'fixture' };
const author = { name: '@Example', channelId: 'UC' + 'a'.repeat(22), isCreator: true, isVerified: false };
const item = { id: 'UgExampleComment', author, content: 'An actual comment about ScrapeCreators https://example.org',
    publishedTimeText: '2 days ago', replyLevel: 0, engagement: { likes: 1200, replies: 1 },
    repliesContinuationToken: 'replyToken' };
const first = { comments: [item], token: 'opaque+/=', version: '2.123' };
const second = { comments: [{ ...item, id: 'UgExampleMore' }], token: null };
const lookup = options => createCommentsLookup({ env, read: async () => first, fallback: assert.fail, notify: () => {}, ...options });
const resume = continuationToken => ({ ...target, continuationToken, cursor: decodeCursor(continuationToken, target) });
const continuation = token => ({ continuationItemRenderer: { continuationEndpoint: { continuationCommand: { token } } } });

function watch(row = continuation('initial'), id = target.id) {
    const itemSectionRenderer = { targetId: 'comments-section', contents: [row] };
    const data = { currentVideoEndpoint: { watchEndpoint: { videoId: id } }, contents: {
        twoColumnWatchNextResults: { results: { results: { contents: [{ itemSectionRenderer }] } } }
    } };
    return { headers: { 'content-type': 'text/html' },
        data: '"INNERTUBE_CLIENT_VERSION":"2.123"; var ytInitialData = ' + JSON.stringify(data) + ';' };
}

function page(newest) {
    const subMenuItems = ['Top', 'Newest'].map((title, index) => ({ title, selected: Boolean(index) === newest,
        serviceEndpoint: { continuationCommand: { token: title } } }));
    const commentsHeaderRenderer = { sortMenu: { sortFilterSubMenuRenderer: { subMenuItems } } };
    const commentId = newest ? second.comments[0].id : item.id;
    const commentThreadRenderer = { commentViewModel: { commentViewModel: { commentKey: 'key', commentId } },
        replies: { commentRepliesRenderer: { contents: [continuation('replyToken')] } } };
    const commentEntityPayload = { key: 'key', properties: { commentId, content: { content: item.content },
        publishedTime: item.publishedTimeText, replyLevel: 0 }, author: { ...author, displayName: author.name },
        toolbar: { likeCountA11y: '1.2K likes', replyCountA11y: '1 reply' } };
    return {
        onResponseReceivedEndpoints: [{ reloadContinuationItemsCommand: { targetId: 'comments-section',
            continuationItems: [{ commentsHeaderRenderer }, { commentThreadRenderer }, continuation(first.token)] } }],
        frameworkUpdates: { entityBatchUpdate: { mutations: [{ payload: { commentEntityPayload } }] } }
    };
}

test('public reader uses the requested sort, keeps reply and page cursors separate and rejects incomplete entities', async t => {
    let html = watch(), data = page(false);
    const calls = [];
    const proxy = 'http://localhost:8080';
    t.mock.method(axios, 'get', async request => {
        assert.equal(request, target.url + '&hl=en');
        return html;
    });
    t.mock.method(axios, 'post', async (request, body, options) => {
        assert.equal(request, 'https://www.youtube.com/youtubei/v1/next');
        assert.equal(options.maxRedirects, 0);
        calls.push(body.continuation);
        return { status: 200, data: body.continuation === 'Newest' ? page(true) : data };
    });
    const input = commentTarget(url, 'newest');
    const result = normalizeComments(await readComments(input, proxy), input, false);
    assert.deepEqual(calls, ['initial', 'Newest']);
    const row = result.comments[0];
    assert.equal(row.content, item.content);
    assert.equal(row.id, second.comments[0].id);
    assert.equal(row.publishedTime, null);
    assert.deepEqual(row.engagement, item.engagement);
    assert.equal(row.repliesContinuationToken, 'replyToken');
    assert.equal(decodeCursor(result.continuationToken, input).token, first.token);
    data.frameworkUpdates.entityBatchUpdate.mutations = [];
    await assert.rejects(readComments(target, proxy));
    html = watch(continuation('initial'), 'AAAAAAAAAAA');
    await assert.rejects(readComments(target, proxy));
    html = watch({ messageRenderer: { text: { simpleText: 'Comments are turned off.' } } });
    await assert.rejects(readComments(target, proxy), { commentsDisabled: true });
    html = watch({ messageRenderer: { text: { simpleText: 'No comments yet' } } });
    assert.deepEqual((await readComments(target, proxy)).comments, []);
    html = watch({});
    await assert.rejects(readComments(target, proxy));
});

test('comments first page shares one debit, isolates order and age, and binds public pages to their source', async () => {
    let reads = 0, time = 0;
    const get = lookup({ now: () => time, read: async t => { reads++; return t.cursor ? second : first; } });
    const [one, duplicate] = await Promise.all([get(target, '1d', user, charge), get(target, '1d', user, assert.fail)]);
    assert.equal(one.credits_charged, 1);
    assert.equal(duplicate.credits_charged, 0);
    assert.equal((await get(target, '1d', user, assert.fail)).credits_charged, 0);
    await get(commentTarget(url, 'newest'), '1d', user, charge);
    await get(target, undefined, user, charge);
    time += 86400001;
    await get(target, '1d', user, charge);
    for (const other of [commentTarget(url, 'newest'), commentTarget('https://youtu.be/jNQXAC9IVRw')]) {
        assert.throws(() => decodeCursor(one.continuationToken, other), { statusCode: 400 });
    }
    for (let i = 0; i < 2; i++) {
        const page = await get(resume(one.continuationToken), '1d', user, charge);
        assert.equal(page.comments[0].id, second.comments[0].id);
        assert.equal(page.credits_charged, 1);
        assert.equal(page.continuationToken, null);
    }
    assert.equal(reads, 6);
});

test('failed debits and repeated boundaries never publish a cache entry or switch providers', async () => {
    let reads = 0;
    const get = lookup({ read: async () => { reads++; return first; } });
    await assert.rejects(get(target, '1d', user, () => { throw Error('debit'); }), /debit/);
    const result = await get(target, '1d', user, charge);
    await assert.rejects(get(resume(result.continuationToken), '1d', user, assert.fail), { statusCode: 400 });
    await get(target, '1d', user, charge);
    assert.equal(reads, 4);
});

test('both proxies precede the managed fallback, which alone receives its cursors', async t => {
    const calls = [];
    t.mock.method(axios, 'get', async (request, { params }) => {
        assert.equal(request, 'https://api.scrapecreators.com/v1/youtube/video/comments');
        calls.push(params);
        return { status: 200, data: { success: true, credits_remaining: 999, cached: !!params.continuationToken,
            comments: params.continuationToken ? second.comments : [{ ...item, debug: 'secret' }],
            continuationToken: params.continuationToken ? null : first.token } };
    });
    const get = createCommentsLookup({ env, notify: () => {}, read: async (_, proxy) => {
        calls.push(proxy);
        return { comments: [{}], token: null };
    } });
    const result = await get(target, undefined, user, charge);
    assert.equal(result.credits_remaining, 200);
    assert.equal(result.comments[0].debug, undefined);
    assert.equal((await get(resume(result.continuationToken), '1d', user, assert.fail)).credits_charged, 0);
    assert.deepEqual(calls, ['primary', 'backup', { url: target.url, order: 'top' },
        { url: target.url, order: 'top', continuationToken: first.token }]);
});

test('cooldowns pause one proxy and warnings only contain safe metadata', async () => {
    const calls = [], alerts = [];
    let now = 0;
    const get = lookup({ now: () => now, notify: e => alerts.push(e), read: async (_, proxy) => {
        calls.push(proxy);
        if (proxy === 'primary') throw Error('secret');
        return first;
    } });
    for (let i = 0; i < 4; i++) await get(target, undefined, user, charge);
    assert.deepEqual(calls, ['primary', 'backup', 'primary', 'backup', 'primary', 'backup', 'backup']);
    assert.equal(alerts.length, 3);
    assert.ok(alerts.every(a => a.comments && a.stage === 'Decodo'));
    assert.doesNotMatch(JSON.stringify(alerts), /secret/);
    now += 300000;
    await get(target, undefined, user, charge);
    assert.equal(calls.at(-2), 'primary');
});

test('explicit empty content keeps its place, missing fields and entirely unreadable pages fail', () => {
    const blank = { ...second.comments[0], content: '' };
    const result = normalizeComments({ comments: [blank, item], token: null }, target, false);
    assert.deepEqual(result.comments.map(c => c.id), [blank.id, item.id]);
    assert.equal(result.comments[0].content, '');
    assert.throws(() => normalizeComments({ comments: [blank], token: null }, target, false));
    assert.throws(() => normalizeComments({ comments: [item, { ...blank, content: undefined }], token: null }, target, false));
});

test('managed auth failures stay separate from confirmed disabled comments', async t => {
    let error = 'secret provider key expired';
    t.mock.method(axios, 'get', async () => ({ status: 403, data: { success: false, error } }));
    const get = createCommentsLookup({ env: { SCRAPE_CREATORS_API_KEY: 'fixture' }, notify: () => {} });
    await assert.rejects(get(target, undefined, user, assert.fail), { statusCode: 502 });
    error = 'Comments are disabled for this video';
    await assert.rejects(get(target, undefined, user, assert.fail), { statusCode: 403, commentsDisabled: true });
});

test('GET /v1/youtube/video/comments validates inputs, handles overload, sanitizes errors and logs once', async t => {
    const logs = [], depletion = [], alerts = [];
    let calls = 0, mode;
    const get = lookup({ env: { PROXY_URL: 'primary' }, notify: event => alerts.push(event), read: async input => {
        calls++;
        if (mode === 'busy') throw new ProfileBusyError();
        if (mode === 'disabled') disabled();
        if (mode === 'timeout') throw Object.assign(Error('private'), { code: 'ETIMEDOUT' });
        if (mode === 'upstream') throw Error('secret https://private.test');
        return input.cursor ? second : first;
    } });
    const app = express();
    const endpoint = '/v1/youtube/video/comments';
    app.use('/v1', publicApiErrors, universalCacheMiddleware);
    app.get(endpoint, (req, res, next) => { req.user = { ...user, credits: Number(req.get('balance')) }; next(); },
        videoComments({ lookup: get, chargeProfile: charge, logApiRequest: async (_, ...args) => logs.push(args),
            sequenzy: { trackCreditDepletion: (_, value) => depletion.push(value) } }));
    const server = app.listen(0, '127.0.0.1');
    t.after(() => server.close());
    await once(server, 'listening');
    const send = async (query, status, balance = 201) => {
        const res = await fetch('http://127.0.0.1:' + server.address().port + endpoint + '?' + query,
            { headers: { balance: String(balance) } });
        assert.equal(res.status, status);
        assert.equal(res.headers.get('cache-control'), 'private, no-store');
        if (status === 503) assert.equal(res.headers.get('retry-after'), '5');
        const body = await res.json();
        if (status !== 200) {
            assert.equal(body.credits_charged, 0);
            assert.doesNotMatch(body.error, /secret|https:|private|ScrapeCreators/);
        }
        return body;
    };
    const query = 'url=' + encodeURIComponent(url + '?si=secret');
    for (const q of ['', 'url=https://example.org', query + '&order=bad', query + '&cursor=!',
        query + '&cursor=first&continuationToken=second', query + '&cache_max_age=4d']) await send(q, 400);
    await send(query, 403, 0);
    assert.equal(calls, 0);
    const result = await send(query + '&cache_max_age=1d', 200);
    assert.equal(result.credits_remaining, 200);
    assert.equal((await send(query + '&cache_max_age=1d', 200, 9)).credits_remaining, 9);
    assert.deepEqual(depletion, [200]);
    assert.equal((await send(query + '&cursor=' + result.continuationToken, 200)).comments[0].id, second.comments[0].id);
    mode = 'disabled';
    assert.match((await send(query, 403)).error, /disabled/);
    assert.equal(alerts.length, 0);
    mode = 'busy';
    await send(query, 503);
    mode = 'upstream';
    await send(query, 502);
    mode = 'timeout';
    await send(query, 504);
    assert.ok(alerts.some(a => a.stage === 'Queue'));
    assert.ok(alerts.some(a => a.stage === 'Endpoint'));
    assert.equal(logs.length, 14);
    assert.ok(logs.every(entry => entry[0] === endpoint));
    assert.doesNotMatch(JSON.stringify(logs), /ytm1|secret|replyToken/);
});

test('public cursor resumes directly without replaying the watch page or buying a replacement page', async t => {
    const input = resume(normalizeComments(first, target, false).continuationToken);
    const proxy = 'http://localhost:8080';
    let mode = 'ok';
    t.mock.method(axios, 'get', assert.fail);
    t.mock.method(axios, 'post', async (url, body) => {
        assert.equal(body.continuation, first.token);
        assert.equal(body.context.client.clientVersion, first.version);
        if (mode === 'expired') return { status: 400 };
        const data = page(true);
        const command = data.onResponseReceivedEndpoints[0].reloadContinuationItemsCommand;
        command.continuationItems = [command.continuationItems[1]];
        data.onResponseReceivedEndpoints = [{ appendContinuationItemsAction: command }];
        return { data, status: 200 };
    });
    const get = createCommentsLookup({ env: { ...env, PROXY_URL: proxy, RAYOBYTE_PROXY_URL: '' },
        fallback: assert.fail, notify: () => {} });
    const response = await get(input, undefined, user, charge);
    assert.equal(response.comments[0].id, second.comments[0].id);
    assert.equal(response.continuationToken, null);
    mode = 'expired';
    await assert.rejects(get(input, undefined, user, assert.fail), { statusCode: 400 });
});
