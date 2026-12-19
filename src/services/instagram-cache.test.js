const test = require('node:test');
const assert = require('node:assert/strict');
const { createLookup } = require('./instagram-basic-profile');
const { createProfileLookup } = require('./instagram-full-profile');
const { createPostsLookup } = require('./instagram-user-posts');

const user = { username: 'fixture', pk: '123', full_name: 'Example', is_private: false, profile_pic_url: 'photo' };
const day = 86400000;
const options = { notify: assert.fail, remember: () => {}, fallback: assert.fail, browser: assert.fail };

test('all three services fetch by default without seeding or replacing opt-in results', async () => {
    let basicReads = 0, profileReads = 0, postReads = 0;
    const basic = createLookup(assert.fail, assert.fail, assert.fail, {
        readPage: async () => ({ ...user, version: ++basicReads })
    });
    const profile = createProfileLookup({ ...options,
        readPage: async () => ({ user: { ...user, version: ++profileReads } })
    });
    const posts = createPostsLookup({ ...options,
        readPage: async () => ({ user: { ...user, version: ++postReads }, posts: [] })
    });
    for (const lookup of [
        (optIn, debit) => basic('123', optIn ? '1d' : undefined, 'fixture', debit),
        (optIn, debit) => profile('fixture', false, optIn ? '1d' : undefined, debit),
        (optIn, debit) => posts('fixture', false, null, optIn ? day : undefined, debit)
    ]) {
        let cost = 0;
        const results = [];
        for (const optIn of [false, false, true, true, false, true]) {
            const data = await lookup(optIn, n => { cost += n; });
            results.push([(data.user || data).version, data.credits_charged]);
        }
        assert.deepEqual(results, [[1,1], [2,1], [3,1], [3,0], [4,1], [3,0]]);
        assert.equal(cost, 4);
    }
});

test('only opted-in profile requests forward cache_max_age to the provider', async t => {
    const key = process.env.SCRAPE_CREATORS_API_KEY;
    process.env.SCRAPE_CREATORS_API_KEY = 'fixture';
    t.after(() => {
        if (key === undefined) delete process.env.SCRAPE_CREATORS_API_KEY;
        else process.env.SCRAPE_CREATORS_API_KEY = key;
    });
    const seen = [];
    t.mock.method(global, 'fetch', async url => {
        seen.push([url.pathname, url.searchParams.get('cache_max_age')]);
        return { ok: true, json: async () => url.pathname.endsWith('basic-profile') ? user : { user } };
    });
    const basic = createLookup(async () => null, undefined, async () => null);
    const profile = createProfileLookup({ readPage: async () => null, browser: async () => null, notify: () => {} });
    for (const age of [undefined, '3d']) {
        await basic('123', age, 'fixture');
        await profile('fixture', false, age);
    }
    assert.deepEqual(seen, [
        ['/v1/instagram/basic-profile', null], ['/v1/instagram/profile', null],
        ['/v1/instagram/basic-profile', '3d'], ['/v1/instagram/profile', '3d']
    ]);
});

test('user posts fetch every page by default', async () => {
    const actions = [];
    const lookup = createPostsLookup({ ...options,
        readPage: async () => {
            actions.push('first');
            return { user, posts: [], next_cursor: 'second' };
        },
        fallback: async (_, trim, cursor) => {
            actions.push(cursor);
            return { user, posts: [] };
        }
    });
    for (let i = 0; i < 2; i++) {
        const first = await lookup('fixture', false);
        const next = await lookup('fixture', false, first.next_cursor);
        assert.equal(first.credits_charged, 1);
        assert.equal(next.credits_charged, 1);
    }
    assert.deepEqual(actions, ['first', 'second', 'first', 'second']);
});

test('cache_max_age applies only to the first page, never to a provider cursor', async () => {
    const visits = [];
    const lookup = createPostsLookup({ ...options,
        readPage: async () => {
            visits.push('first');
            return { user, posts: [], next_cursor: 'second' };
        },
        fallback: async (_, trim, cursor) => {
            visits.push(cursor);
            return { user, posts: [{ code: 'post' + visits.length }] };
        }
    });
    let credits = 0;
    const run = cursor => lookup('fixture', false, cursor, day, n => { credits += n; });
    const first = await run(null);
    assert.equal((await run(null)).credits_charged, 0);
    const second = await run(first.next_cursor);
    const repeated = await run(first.next_cursor);
    assert.notEqual(second.posts[0].code, repeated.posts[0].code);
    assert.deepEqual(visits, ['first', 'second', 'second']);
    assert.equal(credits, 3);
});
