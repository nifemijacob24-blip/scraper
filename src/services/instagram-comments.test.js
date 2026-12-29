const test = require('node:test');
const assert = require('node:assert/strict');
const { createCommentsLookup } = require('./instagram-comments');
const { parsePublicComments, parseManagedComments } = require('../scrapers/instagram-comments');
const { ProfileBusyError } = require('./instagram-capacity');
const { universalCacheMiddleware } = require('../../cacheMiddleware');

const shortcode = 'AbC_123';
const first = { id: '18114860837224228', text: 'One' };
const second = { id: '18114860837224229', text: 'Two' };
const third = { id: '18114860837224230', text: 'Three' };
const params = { shortcode, cache_max_age: '1d' };
const replies = { ...params, includeReplies: true };
const managed = (comments, cursor = null) => ({ success: true, comments, cursor });
function html(rows = [first, second], overrides = {}) {
    const edges = rows.map(row => ({ node: { pk: row.id, text: row.text, created_at: 1700000000,
        user: { username: 'author', pk: '123' }, comment_like_count: 0 } }));
    const media = { pk: '456', code: shortcode,
        if_not_gated_logged_out: { code: shortcode, pk: '456', user: { is_private: false }, comment_count: rows.length },
        comments_connection: { edges, page_info: { has_next_page: !!rows.length, end_cursor: 'web' } },
        ...overrides };
    const result = { data: { xig_polaris_media: media } };
    return '<script type="application/json">' + JSON.stringify({ result }) + '</script>';
}
const options = { primary: 'backup', backup: 'primary', backupName: 'Rayobyte',
    read: async () => html(), fetchPage: assert.fail, notify: assert.fail };

test('public comments require a matching, ungated post and complete pagination', () => {
    const data = parsePublicComments(html(), shortcode);
    assert.equal(data.comments[0].id, first.id);
    assert.equal(data.comments[0].created_at, '2023-11-14T22:13:20.000Z');
    assert.equal(data.comments[0].child_comment_count, null);
    assert.equal(data.comments[0].comment_like_count, 0);
    assert.notEqual(data.cursor, 'web');
    for (const page of [html([first, first]), html([first], { code: 'other' }),
        html([first], { gating_ruling: 'blocked' }), html([first], { if_not_gated_logged_out: null }),
        html([first], { comments_connection: { edges: [] } }), '<html>Login</html>']) {
        assert.equal(parsePublicComments(page, shortcode), undefined);
    }
});

test('backup recovers and the failed proxy cools down separately', async () => {
    const attempts = [], alerts = [];
    const lookup = createCommentsLookup({ ...options, notify: event => alerts.push(event),
        read: async (path, proxy) => {
            assert.equal(path, 'p/AbC_123/');
            attempts.push(proxy);
            if (proxy === 'primary') throw Error('private proxy data');
            return html();
        } });
    for (let i = 0; i < 4; i++) {
        assert.equal((await lookup({ shortcode }, () => {}, 1)).credits_charged, 1);
    }
    assert.equal(attempts.length, 7);
    assert.equal(alerts.length, 3);
    assert.ok(alerts.every(event => event.comments && event.stage === 'Rayobyte'));
    assert.doesNotMatch(JSON.stringify(alerts), /private proxy data/);
});

test('public boundary skips overlap, handles two managed calls and never caches cursors', async () => {
    const calls = [], costs = [];
    const lookup = createCommentsLookup({ ...options, fetchPage: async ({ cursor }) => {
        calls.push(cursor);
        return cursor ? managed([second, third], 'last') : managed([first, second], 'opaque+/=');
    } });
    const run = cursor => lookup({ ...params, cursor }, n => costs.push(n), 1);
    const start = await run();
    const next = await run(start.cursor);
    assert.deepEqual(next.comments, [third]);
    assert.equal(next.cursor, 'last');
    await run(start.cursor);
    assert.deepEqual(calls, [null, 'opaque+/=', null, 'opaque+/=']);
    assert.deepEqual(costs, [1, 1, 1]);
    await assert.rejects(lookup({ ...replies, cursor: start.cursor }, assert.fail, 15), { statusCode: 400 });
    await assert.rejects(lookup({ shortcode: 'Other', cursor: start.cursor }, assert.fail, 1), { statusCode: 400 });
});

test('continuation uses the unseen tail and invalidates stale boundaries', async () => {
    let changed = false;
    const lookup = createCommentsLookup({ ...options,
        fetchPage: async () => managed(changed ? [third] : [first, second, third]) });
    const start = await lookup(params, () => {}, 1);
    const query = { ...params, cursor: start.cursor };
    assert.deepEqual((await lookup(query, () => {}, 1)).comments, [third]);
    changed = true;
    await assert.rejects(lookup(query, assert.fail, 1), { statusCode: 409 });
    assert.equal((await lookup(params, () => {}, 1)).credits_charged, 1);
});

test('replies cost 15 total, cache separately and check the balance before paid work', async () => {
    let calls = 0;
    const lookup = createCommentsLookup({ ...options, fetchPage: async ({ includeReplies }) => {
        calls++;
        assert.equal(includeReplies, true);
        return { ...managed([{ ...first, replies: [] }]), credits_charged: 1, credits_remaining: 888 };
    } });
    const costs = [];
    const run = (query, balance) => lookup(query, n => costs.push(n), balance);
    await run(params, 1);
    await assert.rejects(run(replies, 14), { statusCode: 403 });
    assert.equal(calls, 0);
    const [a, b] = await Promise.all([run(replies, 15), run(replies, 15)]);
    assert.equal(a.credits_charged, 15);
    assert.equal(a.credits_remaining, undefined);
    assert.equal(b.credits_charged, 0);
    assert.equal((await run(replies, 1)).credits_charged, 0);
    await run({ shortcode, includeReplies: true }, 15);
    assert.equal(calls, 2);
    assert.deepEqual(costs, [1, 15, 15]);
    const res = { set: (header, value) => assert.deepEqual([header, value], ['Cache-Control', 'private, no-store']) };
    assert.equal(universalCacheMiddleware({ path: '/instagram/post/comments' }, res, () => true), true);
});

test('empty responses, paid cache hits, invalid replies and failed debits', async () => {
    const empty = createCommentsLookup({ ...options, read: async () => html([]), fetchPage: async () => managed([]) });
    for (const query of [params, replies]) {
        assert.equal((await empty(query, assert.fail, 15)).credits_charged, 0);
    }
    for (const bad of [managed([first]), managed([first, first]), managed([], 'more'),
        managed([{ ...first, replies: [{}] }]), { success: true, message: 'fail' }]) {
        assert.throws(() => parseManagedComments(bad, null, true));
    }
    assert.throws(() => parseManagedComments(managed([first], 'loop'), 'loop', false));
    let calls = 0;
    const lookup = createCommentsLookup({ ...options, fetchPage: async () => ({
        ...managed([{ ...first, replies: [second] }]), cached: ++calls === 2 }) });
    await assert.rejects(lookup(replies, () => { throw Error('debit'); }, 15), /debit/);
    assert.equal((await lookup(replies, assert.fail, 15)).credits_charged, 0);
    assert.equal((await lookup(replies, () => {}, 15)).credits_charged, 15);
});

test('managed requests preserve opaque cursors, limit parameters and mask provider authentication failures', async t => {
    const old = process.env.SCRAPE_CREATORS_API_KEY;
    process.env.SCRAPE_CREATORS_API_KEY = 'fixture';
    t.after(() => {
        if (old === undefined) delete process.env.SCRAPE_CREATORS_API_KEY;
        else process.env.SCRAPE_CREATORS_API_KEY = old;
    });
    const calls = [];
    t.mock.method(global, 'fetch', async url => {
        assert.equal(url.pathname, '/v2/instagram/post/comments');
        calls.push(Object.fromEntries(url.searchParams));
        if (calls.length === 2) return { ok: false, status: 401 };
        return { ok: true, json: async () => ({ success: true, data: { comments: [first], cursor: null } }) };
    });
    const lookup = createCommentsLookup({ ...options, fetchPage: undefined, read: async () => '', notify: () => {} });
    await lookup(params, () => {}, 1);
    await assert.rejects(lookup({ ...replies, cursor: 'a+ b/=' }, assert.fail, 15), { statusCode: 502 });
    const url = 'https://www.instagram.com/p/' + shortcode + '/';
    assert.deepEqual(calls, [{ url }, { url, cursor: 'a+ b/=', include_replies: 'true' }]);
});

test('queue pressure never causes a provider call', async () => {
    const lookup = createCommentsLookup({ ...options, runLookup: async () => { throw new ProfileBusyError(); } });
    await assert.rejects(lookup(replies, assert.fail, 15), ProfileBusyError);
});

test('a new comment before the public page is safe, but a gap or reordering forces a free restart', async () => {
    const newer = { id: '18114860837224231', text: 'New' };
    let rows = [newer, first, second, third];
    const lookup = createCommentsLookup({ ...options, fetchPage: async () => managed(rows) });
    const { cursor } = await lookup(params, () => {}, 1);
    const query = { shortcode, cursor };
    assert.deepEqual((await lookup(query, () => {}, 1)).comments, [third]);
    for (const changed of [[first, newer, second, third], [second, first, third], [second, third]]) {
        rows = changed;
        await assert.rejects(lookup(query, assert.fail, 1), { statusCode: 409 });
    }
});

test('the last provider credit stops follow-up calls without interrupting free hits or public pages', async t => {
    let now = 1000, calls = 0;
    t.mock.method(Date, 'now', () => now);
    const lookup = createCommentsLookup({ ...options, fetchPage: async ({ cursor }) => {
        calls++;
        if (cursor === 'next') return { ...managed([third]), credits_remaining: 0 };
        return { ...managed([first, second], 'next'), credits_remaining: 0 };
    } });
    const { cursor } = await lookup(params, () => {}, 1);
    await assert.rejects(lookup({ shortcode, cursor }, assert.fail, 1), { statusCode: 503, code: 'COMMENTS_QUOTA' });
    await assert.rejects(lookup(replies, assert.fail, 15), { statusCode: 503 });
    assert.equal((await lookup(params, assert.fail, 1)).credits_charged, 0);
    assert.equal((await lookup({ shortcode }, n => assert.equal(n, 1), 1)).comments.length, 2);
    assert.equal(calls, 1);
    now += 300001;
    const fresh = await lookup({ shortcode, cursor: 'next' }, n => assert.equal(n, 1), 1);
    assert.equal(fresh.credits_charged, 1);
    assert.equal(fresh.credits_remaining, undefined);
    assert.equal(calls, 2);
});

test('a managed payment error is kept separate from the customer balance', async t => {
    const old = process.env.SCRAPE_CREATORS_API_KEY;
    process.env.SCRAPE_CREATORS_API_KEY = 'fixture';
    t.after(() => {
        if (old === undefined) delete process.env.SCRAPE_CREATORS_API_KEY;
        else process.env.SCRAPE_CREATORS_API_KEY = old;
    });
    const mock = t.mock.method(global, 'fetch', async () => ({ ok: false, status: 402 }));
    const lookup = createCommentsLookup({ ...options, fetchPage: undefined });
    for (const query of [replies, { shortcode, cursor: 'next' }]) {
        await assert.rejects(lookup(query, assert.fail, 15), { statusCode: 503, code: 'COMMENTS_QUOTA' });
    }
    assert.equal(mock.mock.callCount(), 1);
});
