const test = require('node:test');
const assert = require('node:assert/strict');
const { createPostsLookup } = require('./instagram-user-posts');
const { ProfileBusyError } = require('./instagram-capacity');

const user = { pk: '123', id: '456', username: 'fixture', full_name: 'Example', profile_pic_url: 'image',
    follower_count: 5, following_count: 3, media_count: 15, is_private: false };
const node = { pk: '4000000000000000000', code: 'post123', media_type: 8, caption: { text: 'hello' },
    display_uri: 'photo', carousel_media_count: 3, accessibility_caption: 'description' };
const json = root => ({ data: { xig_user_by_username: root } });
const script = root => '<script type="application/json">' + JSON.stringify({ __bbox: { result: json(root) } }) + '</script>';
const timeline = { pk: '123', polaris_ordered_timeline_connection: { edges: [{ node }],
    page_info: { has_next_page: true, end_cursor: 'web-only' } } };
const html = script(user) + script(timeline);
const options = { primary: 'decodo', backup: 'ray', backupName: 'Rayobyte',
    readPage: async (_, handle, proxy, parse) => parse(html), notify: assert.fail, remember: () => {},
    browser: assert.fail, fallback: assert.fail };
const read = (lookup, cursor = null, trim = false, charge) => lookup('fixture', trim, cursor, 300000, charge);

test('first page uses public metadata, preserves precision, and shares one charge', async () => {
    let reads = 0, debits = 0;
    const lookup = createPostsLookup({ ...options, readPage: async (...args) => {
        reads++;
        return options.readPage(...args);
    } });
    const run = () => read(lookup, null, false, n => { debits += n; });
    const [page, duplicate] = await Promise.all([run(), run()]);
    assert.equal(page.post_count, 1);
    assert.equal(page.has_more, true);
    assert.notEqual(page.next_cursor, 'web-only');
    assert.equal(page.posts[0].pk, node.pk);
    assert.equal(page.posts[0].id, node.pk + '_123');
    assert.equal(page.posts[0].caption.text, 'hello');
    assert.equal(page.posts[0].image_versions2.candidates[0].url, 'photo');
    assert.equal(page.posts[0].like_count, undefined);
    assert.equal(duplicate.credits_charged, 0);
    assert.equal((await run()).credits_charged, 0);
    assert.equal(reads, 1);
    assert.equal(debits, 1);
    assert.equal((await read(lookup, null, true)).posts[0].accessibility_caption, undefined);
    assert.equal(reads, 2);
});

test('Rayobyte timeout retries on Decodo and browser completes the same account', async () => {
    const attempts = [], alerts = [];
    const lookup = createPostsLookup({ ...options, notify: e => alerts.push(e),
        readPage: async (_, handle, proxy, parse) => {
            attempts.push(proxy);
            if (proxy === 'ray') throw Object.assign(Error('sensitive'), { code: 'ERR_CANCELED' });
            return parse(script(user));
        },
        browser: async (_, handle, proxy, parser) => {
            attempts.push('browser-' + proxy);
            return parser.fromJson(json(timeline));
        }
    });
    assert.equal((await read(lookup)).posts.length, 1);
    assert.deepEqual(attempts, ['ray', 'decodo', 'browser-decodo']);
    assert.equal(alerts[0].stage, 'Rayobyte');
    assert.equal(alerts[0].posts, true);
    assert.doesNotMatch(JSON.stringify(alerts), /sensitive/);
});

test('provider handoff uses its own cursor and removes duplicates with one customer debit', async () => {
    const calls = [];
    const lookup = createPostsLookup({ ...options, fallback: async (handle, trim, cursor) => {
        calls.push(cursor);
        return { user, posts: cursor ? [node, { code: 'later' }] : [node], next_cursor: cursor ? 'third' : 'second',
            credits_charged: 1, has_more: true };
    } });
    const first = await read(lookup);
    let debits = 0;
    const second = await read(lookup, first.next_cursor, false, n => { debits += n; });
    assert.deepEqual(calls, [null, 'second']);
    assert.deepEqual(second.posts, [{ code: 'later' }]);
    assert.equal(second.next_cursor, 'third');
    assert.equal(second.post_count, 1);
    assert.equal((await read(lookup, first.next_cursor)).credits_charged, 1);
    assert.equal(debits, 1);
    await read(lookup, second.next_cursor);
    assert.deepEqual(calls, [null, 'second', null, 'second', 'third']);
});

test('invalid and stale continuations never charge', async () => {
    const lookup = createPostsLookup({ ...options, fallback: async () => ({ user, posts: [] }) });
    const first = await read(lookup);
    await assert.rejects(read(lookup, first.next_cursor.replace('fixture', 'other'), false, assert.fail), { statusCode: 400 });
    await assert.rejects(read(lookup, first.next_cursor, false, assert.fail), { statusCode: 409 });
    assert.equal((await read(lookup)).credits_charged, 1);
});

test('overload and private accounts do not buy fallback results or debit credits', async () => {
    const overloaded = createPostsLookup({ ...options, readPage: async () => { throw new ProfileBusyError(); } });
    await assert.rejects(read(overloaded, null, false, assert.fail), ProfileBusyError);
    const restricted = createPostsLookup({ ...options,
        readPage: async (_, handle, proxy, parse) => parse(script({ ...user, is_private: true }) + script(timeline)) });
    await assert.rejects(read(restricted, null, false, assert.fail), { statusCode: 403 });
});

test('ScrapeCreators v2 fallback forwards trim, preserves free hits and rejects incomplete payloads', async t => {
    const original = process.env.SCRAPE_CREATORS_API_KEY;
    process.env.SCRAPE_CREATORS_API_KEY = 'fixture';
    t.after(() => {
        if (original === undefined) delete process.env.SCRAPE_CREATORS_API_KEY;
        else process.env.SCRAPE_CREATORS_API_KEY = original;
    });
    const urls = [], alerts = [];
    t.mock.method(global, 'fetch', async url => {
        urls.push(url);
        const body = urls.length === 1 ? { success: true, user, items: [node], more_available: true,
            next_max_id: 'provider', credits_charged: 0 } : { success: true, user, items: [], message: 'unavailable' };
        return { ok: true, status: 200, json: async () => body };
    });
    const lookup = createPostsLookup({ ...options, fallback: undefined, notify: e => alerts.push(e.stage),
        readPage: async () => { throw Error('offline'); } });
    const page = await read(lookup, null, true, assert.fail);
    assert.deepEqual(alerts, ['Rayobyte', 'Decodo']);
    assert.equal(urls[0].pathname, '/v2/instagram/user/posts');
    assert.equal(urls[0].searchParams.get('trim'), 'true');
    assert.equal(page.credits_charged, 0);
    await assert.rejects(read(lookup, page.next_cursor, true, assert.fail), { statusCode: 502 });
    assert.equal(urls[1].searchParams.get('next_max_id'), 'provider');
});

test('all rebuilt routes charge once for fresh provider results and zero for cache hits', async () => {
    const { createLookup } = require('./instagram-basic-profile');
    const { createProfileLookup } = require('./instagram-full-profile');
    for (const cached of [true, false]) {
        let total = 0;
        const debit = cost => { total += cost; };
        const provider = { cached, credits_charged: 3 };
        const basic = createLookup(async () => null, async () => ({ ...user, ...provider }), async () => null);
        const profile = createProfileLookup({ ...options, readPage: async () => { throw Error('offline'); },
            notify: () => {}, fallback: async () => ({ user, ...provider }) });
        const posts = createPostsLookup({ ...options, readPage: async () => ({ user, posts: [node], ...provider }) });
        for (const run of [
            () => basic('123', '7d', null, debit),
            () => profile('fixture', false, '7d', debit),
            () => read(posts, null, false, debit)
        ]) {
            assert.equal((await run()).credits_charged, cached ? 0 : 1);
            assert.equal((await run()).credits_charged, 0);
        }
        assert.equal(total, cached ? 0 : 3);
    }
});
