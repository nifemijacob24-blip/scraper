const test = require('node:test');
const assert = require('node:assert/strict');
const { createHighlightsLookup } = require('./instagram-highlights');
const { createHighlightsParser } = require('../scrapers/instagram-highlights');
const { ProfileBusyError } = require('./instagram-capacity');
const { universalCacheMiddleware } = require('../../cacheMiddleware');

const node = { id: '18029499352961095', title: 'Travel', owner_username: 'sample',
    cover_media_cropped_thumbnail_url: 'https://example.org/cover' };
const list = { edges: [{ node }], page_info: { has_next_page: false } };
function html(connection = list, overrides = {}) {
    const user = { pk: '123', username: 'sample', is_private: false,
        lox_highlights_connection: connection, ...overrides };
    const result = { data: { xig_user_by_username: user } };
    return '<script type="application/json">' + JSON.stringify({ result }) + '</script>';
}
const parser = createHighlightsParser('sample', '123');
const profiles = { handleForId: () => undefined, rememberProfile: () => {} };
const options = { profiles, primary: 'second', backup: 'first', backupName: 'Rayobyte',
    fallback: assert.fail, notify: assert.fail };

test('public highlights validate owner, completeness and explicit empty lists', () => {
    const [item] = parser.fromHtml(html()).highlights;
    assert.equal(item.id, node.id);
    assert.equal(item.owner.id, '123');
    assert.equal(item.cover_media.thumbnail_src, node.cover_media_cropped_thumbnail_url);
    assert.deepEqual(parser.fromHtml(html({ ...list, edges: [] })).highlights, []);
    for (const page of [html(null), html(list, { pk: '999' }), html(list, { is_private: true }),
        html({ edges: [] }), html({ ...list, page_info: { has_next_page: true } }),
        html({ ...list, edges: [{ node }, { node }] }),
        html({ ...list, edges: [{ node: { ...node, owner_username: 'other' } }] })]) {
        assert.equal(parser.fromHtml(page), undefined);
    }
});

test('backup recovers, primary cools down after three failures and alerts are sanitized', async () => {
    const calls = [], alerts = [];
    const lookup = createHighlightsLookup({ ...options, notify: e => alerts.push(e),
        readPage: async (_, handle, proxy, parse) => {
            calls.push(proxy);
            if (proxy === 'first') throw Error('secret');
            return parse(html());
        } });
    for (let i = 0; i < 4; i++) assert.equal((await lookup('sample')).highlights_count, 1);
    assert.deepEqual(calls, ['first','second','first','second','first','second','second']);
    assert.equal(alerts.length, 3);
    assert.ok(alerts.every(e => e.highlights && e.stage === 'Rayobyte'));
    assert.doesNotMatch(JSON.stringify(alerts), /secret/);
});

test('sharing, opt-in cache, fresh requests and conditional debit stay separate', async () => {
    let reads = 0, cost = 0;
    const lookup = createHighlightsLookup({ ...options, readPage: async () => {
        reads++;
        return parser.fromHtml(html());
    } });
    const run = age => lookup('sample', undefined, age, n => { cost += n; });
    const pair = await Promise.all([run(), run()]);
    assert.deepEqual(pair.map(r => r.credits_charged), [1, 0]);
    await assert.rejects(lookup('sample', undefined, '1d', () => { throw Error('debit'); }), /debit/);
    assert.equal((await run('1d')).credits_charged, 1);
    assert.equal((await run('1d')).credits_charged, 0);
    assert.equal((await run()).credits_charged, 1);
    assert.equal(reads, 4);
    assert.equal(cost, 3);
    const res = { set: (k, v) => assert.deepEqual([k, v], ['Cache-Control', 'private, no-store']) };
    assert.equal(universalCacheMiddleware({ path: '/instagram/user/highlights' }, res, () => true), true);
});

test('unknown IDs use managed fallback, known IDs verify the live handle', async t => {
    const old = process.env.SCRAPE_CREATORS_API_KEY;
    process.env.SCRAPE_CREATORS_API_KEY = 'fixture';
    t.after(() => {
        if (old === undefined) delete process.env.SCRAPE_CREATORS_API_KEY;
        else process.env.SCRAPE_CREATORS_API_KEY = old;
    });
    let hint, calls = 0;
    t.mock.method(global, 'fetch', async url => {
        calls++;
        assert.equal(url.search, '?user_id=123');
        return { ok: true, json: async () => ({ success: true, credits_charged: 2,
            data: { highlights: parser.fromHtml(html()).highlights } }) };
    });
    const lookup = createHighlightsLookup({ ...options, fallback: undefined,
        profiles: { handleForId: () => hint, rememberProfile: owner => { hint = owner.username; } },
        readPage: async (_, handle, proxy, parse) => parse(html()) });
    assert.equal((await lookup(undefined, '123')).credits_charged, 1);
    assert.equal((await lookup(undefined, '123')).highlights_count, 1);
    assert.equal(calls, 1);
});

test('missing lists and mismatched owners never charge, provider cache hits stay free', async () => {
    const attempts = [];
    const lookup = createHighlightsLookup({ ...options, notify: e => attempts.push(e.stage),
        readPage: async () => undefined, fallback: async () => {
            attempts.push('managed');
            return { cached: true, highlights: parser.fromHtml(html()).highlights };
        } });
    assert.equal((await lookup('sample', undefined, '1d', assert.fail)).credits_charged, 0);
    assert.deepEqual(attempts, ['Rayobyte', 'Decodo', 'managed']);
    await assert.rejects(lookup('other', undefined, undefined, assert.fail), /Invalid highlights/);
    const missing = createHighlightsLookup({ ...options, fallback: async () => ({}) });
    await assert.rejects(missing(undefined, '123', undefined, assert.fail), /Invalid highlights/);
});

test('GET /v1/instagram/user/highlights maps confirmed absence to 404 and generic upstream errors to 502', async t => {
    const old = process.env.SCRAPE_CREATORS_API_KEY;
    process.env.SCRAPE_CREATORS_API_KEY = 'fixture';
    t.after(() => {
        if (old === undefined) delete process.env.SCRAPE_CREATORS_API_KEY;
        else process.env.SCRAPE_CREATORS_API_KEY = old;
    });
    let response;
    t.mock.method(global, 'fetch', async () => response);
    const lookup = createHighlightsLookup({ ...options, fallback: undefined });
    for (const [status, message, statusCode] of [[404, 'secret', 404], [500, 'User not found', 404], [500, 'secret', 502]]) {
        response = { status, ok: false, json: async () => ({ success: false, message }) };
        await assert.rejects(lookup(undefined, '123', undefined, assert.fail), { statusCode });
    }
});

test('queue saturation bypasses all providers', async () => {
    const lookup = createHighlightsLookup({ ...options, runLookup: async () => { throw new ProfileBusyError(); } });
    await assert.rejects(lookup('sample', undefined, undefined, assert.fail), ProfileBusyError);
});
