const test = require('node:test');
const assert = require('node:assert/strict');
const { searchQuery, searchData } = require('../scrapers/instagram-search');
const { createSearchLookup } = require('./instagram-search');
const { ProfileBusyError } = require('./instagram-capacity');
const { universalCacheMiddleware } = require('../../cacheMiddleware');

const user = { username: 'sample', id: '10000000000000001' };
const options = { primary: 'second', backup: 'first', backupName: 'Rayobyte',
    readPage: assert.fail, fallback: assert.fail, notify: assert.fail, remember: () => {} };
const profile = searchQuery('https://www.instagram.com/Sample/?igsh=secret');

test('profile URLs are distinct from ranked queries and do not retain tracking data', () => {
    assert.deepEqual(profile, { query: 'https://www.instagram.com/sample/', handle: 'sample' });
    for (const query of ['sample', '@sample', 'São Paulo', '#travel', 'https://instagram.com.example/sample']) {
        assert.deepEqual(searchQuery(' ' + query + ' '), { query });
    }
    for (const bad of [null, '', '  ', ['one', 'two'], 'a\nb']) assert.equal(searchQuery(bad), undefined);
});

test('ranked lookup forwards only the query and strips provider metadata', async t => {
    const old = process.env.SCRAPE_CREATORS_API_KEY;
    process.env.SCRAPE_CREATORS_API_KEY = 'fixture';
    t.after(() => {
        if (old === undefined) delete process.env.SCRAPE_CREATORS_API_KEY;
        else process.env.SCRAPE_CREATORS_API_KEY = old;
    });
    const learned = [];
    const query = '#art & design';
    t.mock.method(global, 'fetch', async url => {
        assert.equal(url.pathname, '/v1/instagram/search');
        assert.deepEqual(Object.fromEntries(url.searchParams), { query });
        return { ok: true, json: async () => ({ success: true, query, users: [user],
            hashtags: [{ name: 'art' }], places: [{ name: 'Gallery' }], keywords: [],
            credits_remaining: 999, credits_charged: 2, source: 'private', debug: 'secret' }) };
    });
    const lookup = createSearchLookup({ ...options, fallback: undefined, remember: row => learned.push(row) });
    const result = await lookup({ query }, n => assert.equal(n, 1), 1);
    assert.equal(result.credits_charged, 1);
    assert.deepEqual(learned, [user]);
    assert.deepEqual(Object.keys(result.data), ['query','users','hashtags','places','keywords','rank_token']);
});

test('exact public lookup uses the backup and cools down failed primary', async () => {
    const stages = [];
    const lookup = createSearchLookup({ ...options, notify: event => {
        assert.equal(event.search, true);
        assert.doesNotMatch(JSON.stringify(event), /secret|sample/);
        stages.push(event.stage);
    }, readPage: async (_, handle, proxy, parse) => {
        if (proxy === 'first') throw Error('secret');
        const result = { data: { xig_user_by_username: { pk: user.id, username: handle,
            is_private: false, profile_pic_url: 'photo' } } };
        return parse('<script type="application/json">' + JSON.stringify({ result }) + '</script>');
    } });
    for (let i = 0; i < 4; i++) {
        const response = await lookup(profile, () => {});
        assert.equal(response.data.users[0].id, user.id);
    }
    assert.deepEqual(stages, ['Rayobyte', 'Rayobyte', 'Rayobyte']);
});

test('managed exact lookup rejects unrelated results without charging', async () => {
    const lookup = createSearchLookup({ ...options, readPage: async () => null, notify: () => {},
        fallback: async () => ({ success: true, data: { users: [{ username: 'other' }] } }) });
    await assert.rejects(lookup(profile, assert.fail), { statusCode: 404 });
});

test('empty collections are valid only with a complete successful response', () => {
    const empty = { success: true, users: [], hashtags: [], places: [] };
    assert.deepEqual(searchData(empty, 'q').users, []);
    for (const payload of [{}, { success: true, users: [] }, { ...empty, query: 'other' },
        { ...empty, error: 'secret' }, { ...empty, users: [{}] }, { ...empty, more_available: true }]) {
        assert.throws(() => searchData(payload, 'q'));
    }
});

test('opt-in results stay isolated, duplicates share one debit and provider hits are free', async () => {
    let calls = 0, cost = 0;
    const lookup = createSearchLookup({ ...options, fallback: async ({ query }) => {
        calls++;
        return { success: true, cached: query === 'cached', data: { users: [{ user }] } };
    } });
    const run = (query, cache_max_age) => lookup({ query, cache_max_age }, n => { cost += n; });
    const pair = await Promise.all([run('a'), run('a')]);
    assert.deepEqual(pair.map(r => r.credits_charged), [1, 0]);
    await run('a', '1d');
    await run('b', '1d');
    assert.equal((await run('a', '1d')).credits_charged, 0);
    await run('a');
    await run('cached', '1d');
    await run('cached', '1d');
    assert.equal(calls, 6);
    assert.equal(cost, 4);
    const res = { set: (key, value) => assert.deepEqual([key, value], ['Cache-Control', 'private, no-store']) };
    assert.equal(universalCacheMiddleware({ path: '/instagram/search' }, res, () => true), true);
});

test('low balances and queue pressure never initiate paid search', async () => {
    const lookup = createSearchLookup({ ...options, runLookup: async () => { throw new ProfileBusyError(); } });
    await assert.rejects(lookup({ query: 'q' }, assert.fail, 0), { statusCode: 403 });
    await assert.rejects(lookup({ query: 'q' }, assert.fail, 1), ProfileBusyError);
});
