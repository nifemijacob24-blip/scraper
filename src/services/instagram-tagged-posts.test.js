const test = require('node:test');
const assert = require('node:assert/strict');
const { createTaggedPostsLookup } = require('./instagram-tagged-posts');
const { parseTaggedPage, validTaggedCursor } = require('../scrapers/instagram-tagged-posts');
const { ProfileBusyError } = require('./instagram-capacity');
const { universalCacheMiddleware } = require('../../cacheMiddleware');

const userId = '10000000000000001';
const cursor = 'opaque+/= value';
const first = { pk: '3953402310668919030', code: 'Abc_1', user: { pk: '456' } };
const second = { pk: '3953374600788032611', code: 'Abc_2', user: { pk: '789' } };
const page = { success: true, posts: [first], has_more: true, cursor };
const end = { success: true, posts: [second], has_more: false, cursor: null };

test('tagged posts accept both envelopes and preserve the original author and opaque cursor', () => {
    const expected = { posts: [first], cursor, has_more: true };
    assert.deepEqual(parseTaggedPage(page, userId), expected);
    assert.deepEqual(parseTaggedPage({ success: true, data: expected }, userId), expected);
    assert.deepEqual(parseTaggedPage({ ...end, posts: [] }, userId), { posts: [], cursor: null, has_more: false });
    assert.ok(validTaggedCursor(cursor));
    for (const value of [null, [], ' ', 'a\nb', 'c'.repeat(4097)]) assert.equal(validTaggedCursor(value), false);
});

test('malformed and repeated pages do not turn into billable empty results', async () => {
    for (const payload of [
        { success: true }, { ...page, success: false }, { ...page, user_id: '42' },
        { ...page, posts: [] }, { ...page, has_more: 'true' }, { ...page, cursor: null },
        { ...page, posts: [first, first] }, { ...page, posts: [first, { ...second, pk: first.pk }] },
        { ...page, posts: [{}] }, { ...end, posts: [], message: 'partial response' },
        { ...page, error: 'private provider error' }, { ...page, cursor: 'same' }
    ]) {
        const lookup = createTaggedPostsLookup({ fetchPage: async () => payload });
        await assert.rejects(lookup({ userId, cursor: 'same' }, assert.fail, 1), { statusCode: 502 });
    }
});

test('tagged requests send only user_id and cursor, never forward provider balances or prices', async t => {
    const prior = process.env.SCRAPE_CREATORS_API_KEY;
    process.env.SCRAPE_CREATORS_API_KEY = 'fixture';
    t.after(() => {
        if (prior === undefined) delete process.env.SCRAPE_CREATORS_API_KEY;
        else process.env.SCRAPE_CREATORS_API_KEY = prior;
    });
    const requests = [];
    t.mock.method(global, 'fetch', async (url, options) => {
        assert.equal(url.pathname, '/v1/instagram/user/tagged-posts');
        assert.equal(options.headers['x-api-key'], 'fixture');
        requests.push(Object.fromEntries(url.searchParams));
        const result = url.searchParams.has('cursor') ? end : page;
        return { ok: true, json: async () => ({ ...result, credits_charged: 9, credits_remaining: 123 }) };
    });
    const lookup = createTaggedPostsLookup();
    let cost = 0;
    const run = value => lookup({ userId, cursor: value, cache_max_age: '7d' }, n => { cost += n; }, 10);
    const start = await run();
    assert.equal(start.credits_remaining, undefined);
    assert.equal(start.credits_charged, 1);
    assert.equal((await run()).credits_charged, 0);
    const next = await run(start.cursor);
    assert.equal(next.has_more, false);
    assert.equal(next.cursor, null);
    assert.deepEqual([...start.posts, ...next.posts], [first, second]);
    assert.equal((await run(start.cursor)).credits_charged, 1);
    assert.deepEqual(requests, [{ user_id: userId }, { user_id: userId, cursor }, { user_id: userId, cursor }]);
    assert.equal(cost, 3);
});

test('first-page caching is opt-in, age-limited and isolated by account and freshness', async t => {
    let now = 1000;
    t.mock.method(Date, 'now', () => now);
    let calls = 0;
    const lookup = createTaggedPostsLookup({ fetchPage: async () => { calls++; return page; } });
    const run = (age, id = userId) => lookup({ userId: id, cache_max_age: age }, () => {}, 2);
    const order = await Promise.all([run(), run(), run('7d')]);
    assert.deepEqual(order.map(result => result.credits_charged), [1, 0, 1]);
    assert.equal((await run('1d')).credits_charged, 0);
    assert.equal((await run('1d', '987')).credits_charged, 1);
    now += 2 * 86400000;
    assert.equal((await run()).credits_charged, 1);
    assert.equal((await run('7d')).credits_charged, 0);
    assert.equal((await run('1d')).credits_charged, 1);
    assert.equal(calls, 5);
    const res = { set: (header, value) => assert.deepEqual([header, value], ['Cache-Control', 'private, no-store']) };
    assert.equal(universalCacheMiddleware({ path: '/instagram/user/tagged-posts' }, res, () => true), true);
});

test('expired cursor invalidates only the first page that supplied it', async () => {
    const lookup = createTaggedPostsLookup({ fetchPage: async (_, value) => {
        if (value) throw Object.assign(Error('expired'), { statusCode: 422 });
        return page;
    } });
    const run = value => lookup({ userId, cursor: value, cache_max_age: '1d' }, () => {}, 2);
    await run();
    await assert.rejects(run('other'), { statusCode: 400 });
    assert.equal((await run()).credits_charged, 0);
    await assert.rejects(run(cursor), { statusCode: 400 });
    assert.equal((await run()).credits_charged, 1);
});

test('failed debit and provider hits never seed a fresh local result', async () => {
    let calls = 0;
    const lookup = createTaggedPostsLookup({ fetchPage: async () => ({ ...page, cached: ++calls === 2 }) });
    const params = { userId, cache_max_age: '1d' };
    await assert.rejects(lookup(params, () => { throw Error('debit'); }, 1), /debit/);
    assert.equal((await lookup(params, assert.fail, 1)).credits_charged, 0);
    assert.equal((await lookup(params, () => {}, 1)).credits_charged, 1);
    assert.equal(calls, 3);
});

test('overload and insufficient credit never trigger provider requests', async () => {
    const lookup = createTaggedPostsLookup({ fetchPage: assert.fail,
        runLookup: async () => { throw new ProfileBusyError(); } });
    await assert.rejects(lookup({ userId }, assert.fail, 0), { statusCode: 403 });
    await assert.rejects(lookup({ userId }, assert.fail, 1), ProfileBusyError);
});

test('repeated provider failures pause only the affected mode for five minutes', async t => {
    let now = 1000, calls = 0;
    t.mock.method(Date, 'now', () => now);
    const lookup = createTaggedPostsLookup({ fetchPage: async (_, value) => {
        if (value) return end;
        if (++calls <= 3) throw Object.assign(Error('Unavailable'), { statusCode: 502 });
        return page;
    } });
    for (let i = 0; i < 3; i++) await assert.rejects(lookup({ userId }, assert.fail, 1), { statusCode: 502 });
    await assert.rejects(lookup({ userId }, assert.fail, 1), { statusCode: 503 });
    assert.equal(calls, 3);
    assert.equal((await lookup({ userId, cursor }, () => {}, 1)).has_more, false);
    now += 300001;
    assert.equal((await lookup({ userId }, () => {}, 1)).cursor, cursor);
});
