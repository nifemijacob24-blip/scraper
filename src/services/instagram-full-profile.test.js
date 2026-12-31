const test = require('node:test');
const assert = require('node:assert/strict');
const { createProfileParser, parseHandle } = require('../scrapers/instagram-full-profile');
const { createProfileLookup } = require('./instagram-full-profile');
const { backupSettings, createLookup } = require('./instagram-basic-profile');
const { ProfileBusyError } = require('./instagram-capacity');

const account = { pk: '123', id: '456', username: 'example', full_name: 'Test',
    is_private: false, profile_pic_url: 'https://example.org/photo', follower_count: 8,
    following_count: 2, media_count: 9, account_badges: [] };
const timeline = { pk: '123', polaris_ordered_timeline_connection: {
    page_info: { has_next_page: true, end_cursor: 'next' },
    edges: [{ node: { pk: '90071992547409999', code: 'abcd', media_type: 2, display_uri: 'image',
        caption: { text: 'hello' }, accessibility_caption: 'example' } }]
} };
const result = user => ({ data: { xig_user_by_username: user } });
const script = user => '<script type="application/json">' + JSON.stringify({
    require: [[{ __bbox: { result: result(user) } }]]
}) + '</script>';
const page = script(timeline) + script(account);

test('GET /v1/instagram/profile and /v1/instagram/user/highlights stop on structured missing profiles', async () => {
    const { createHighlightsLookup } = require('./instagram-highlights');
    const { checkProfilePage } = require('../scrapers/instagram-basic-browser');
    const html = props => '<script type="application/json">' + JSON.stringify({
        entryPoint: { __dr: 'PolarisErrorRoot.entrypoint' }, props: { page_logging: { name: 'httpErrorPage' },
            page_type: 'PROFILE', show_lox_redesigned_404_page: true, failure_reason: null, restricted_age: null, ...props }
    }) + '</script>';
    for (const change of [{ failure_reason: 'blocked' }, { restricted_age: 18 }, { page_type: 'POST' }]) {
        assert.doesNotThrow(() => checkProfilePage(html(change)));
    }
    const calls = [];
    const options = { primary: 'dec', backup: 'ray', backupName: 'Rayobyte',
        readPage: async (_, handle, proxy, parse) => { calls.push(proxy); return parse(html()); },
        browser: assert.fail, fallback: assert.fail, notify: assert.fail };
    await assert.rejects(createProfileLookup(options)('example', false, undefined, assert.fail), { statusCode: 404 });
    await assert.rejects(createHighlightsLookup(options)('example', undefined, undefined, assert.fail), { statusCode: 404 });
    assert.deepEqual(calls, ['ray', 'ray']);
});

test('Rayobyte takes precedence and falls back to legacy configuration when unset', () => {
    assert.equal(backupSettings({}).backup, undefined);
    const env = { RAYOBYTE_PROXY_URL: ' ray ', OXYLABS_PROXY_URL: 'oxy' };
    assert.deepEqual(backupSettings(env), { backup: 'ray', backupName: 'Rayobyte' });
    assert.deepEqual(backupSettings({ ...env, RAYOBYTE_PROXY_URL: ' ' }),
        { backup: 'oxy', backupName: 'Oxylabs' });
});

test('basic and full profile use Decodo after Rayobyte and alert with the correct provider', async () => {
    const visits = [], alerts = [];
    const settings = { primary: 'decodo', ...backupSettings({ RAYOBYTE_PROXY_URL: 'ray' }) };
    const notify = event => alerts.push(event.stage);
    const basic = createLookup(async (id, proxy) => {
        visits.push(proxy);
        if (proxy === 'decodo') return account;
        throw Error('timeout');
    }, assert.fail, assert.fail, { ...settings, onFailure: notify });
    assert.equal((await basic('123', '7d')).pk, '123');
    const full = createProfileLookup({
        ...settings, notify, remember: () => {},
        readPage: async (_, handle, proxy) => {
            visits.push(proxy);
            throw Error('offline');
        },
        fallback: async () => {
            visits.push('scrapecreators');
            return { user: account };
        }
    });
    await full('example', false, '7d');
    assert.deepEqual(visits, ['ray', 'decodo', 'ray', 'decodo', 'scrapecreators']);
    assert.deepEqual(alerts, ['Rayobyte', 'Rayobyte', 'Decodo']);
});

test('full profile retries a Decodo timeout on Oxylabs with one debit and a fresh parser', async () => {
    const visits = [], alerts = [];
    let charged = 0;
    const lookup = createProfileLookup({
        primary: 'primary', backup: 'backup', remember: () => {}, fallback: assert.fail,
        notify: event => alerts.push(event.stage),
        readPage: async (_, handle, proxy, parse) => {
            visits.push(proxy);
            if (proxy === 'primary') {
                parse(script(account));
                throw Object.assign(Error('timeout'), { response: { status: 522 } });
            }
            return parse(script(timeline));
        },
        browser: async (_, handle, proxy, parser) => {
            visits.push('browser-' + proxy);
            return parser.fromJson(result(account));
        }
    });
    const read = () => lookup('example', false, '7d', cost => { charged += cost; });
    assert.equal((await read()).user.id, account.pk);
    assert.equal((await read()).credits_charged, 0);
    assert.equal(charged, 1);
    assert.deepEqual(alerts, ['Decodo']);
    assert.deepEqual(visits, ['primary', 'backup', 'browser-backup']);
});

test('full profile tries both proxies before ScrapeCreators and isolates cooldowns', async () => {
    const visits = [], alerts = [];
    const lookup = createProfileLookup({
        primary: 'primary', backup: 'backup', remember: () => {},
        notify: event => alerts.push(event.stage),
        readPage: async (_, handle, proxy) => {
            visits.push(proxy);
            if (proxy === 'primary') throw Error('offline');
            return { user: { ...account, username: handle === 'first' ? 'wrong' : handle } };
        },
        fallback: async handle => {
            visits.push('fallback');
            return { user: { ...account, username: handle }, credits_charged: 0 };
        }
    });
    for (const name of ['first', 'second', 'third', 'fourth']) {
        assert.equal((await lookup(name, false, '7d')).user.username, name);
    }
    assert.deepEqual(visits, ['primary', 'backup', 'fallback', 'primary', 'backup', 'primary', 'backup', 'backup']);
    assert.deepEqual(alerts, ['Decodo', 'Oxylabs', 'Decodo', 'Decodo']);
});

test('accepts handles and Instagram profile URLs only', () => {
    for (const value of ['@Example', 'https://www.instagram.com/example/?a=1', 'instagram.com/EXAMPLE']) {
        assert.equal(parseHandle(value), 'example');
    }
    for (const value of [['example'], 'https://example.org/example', 'x/y', 'instagram.com/p/code', '']) {
        assert.equal(parseHandle(value), undefined);
    }
});

test('joins timeline by pk, normalizes profile, and preserves exact post IDs', () => {
    const { user, cursor } = createProfileParser('example', false).fromHtml(page);
    assert.equal(user.id, '123');
    assert.equal(user.edge_followed_by.count, 8);
    assert.equal(user.edge_follow.count, 2);
    assert.equal(user.edge_owner_to_timeline_media.count, 9);
    const post = user.edge_owner_to_timeline_media.edges[0].node;
    assert.equal(post.id, '90071992547409999');
    assert.equal(post.shortcode, 'abcd');
    assert.equal(post.__typename, 'GraphVideo');
    assert.equal(post.edge_media_to_caption.edges[0].node.text, 'hello');
    assert.equal(cursor, 'next');
});

test('browser can complete partial data but cannot attach another account timeline', () => {
    const parser = createProfileParser('example', true);
    assert.equal(parser.fromHtml(script(account)), undefined);
    assert.equal(parser.fromJson(result({ ...timeline, pk: '987' })), undefined);
    const profile = parser.fromJson(result(timeline));
    assert.equal(profile.user.account_badges, undefined);
    assert.equal(profile.user.edge_owner_to_timeline_media.edges[0].node.accessibility_caption, undefined);
    assert.equal(createProfileParser('different').fromHtml(page), undefined);
});

test('private profile omits posts and cursor, empty account needs no timeline', () => {
    const profile = createProfileParser('example').fromHtml(script({ ...account, is_private: true }) + script(timeline));
    assert.deepEqual(profile.user.edge_owner_to_timeline_media.edges, []);
    assert.equal(profile.cursor, null);
    const empty = createProfileParser('example').fromHtml(script({ ...account, media_count: 0 }));
    assert.equal(empty.user.edge_owner_to_timeline_media.count, 0);
});

test('fresh, concurrent and cached lookups share one debit per trim setting', async () => {
    let reads = 0, charged = 0;
    const lookup = createProfileLookup({
        readPage: async (_, handle, proxy, parse) => { reads++; return parse(page); },
        browser: assert.fail, fallback: assert.fail, remember: () => {}, notify: assert.fail
    });
    const run = trim => lookup('example', trim, '7d', cost => { charged += cost; });
    const results = await Promise.all([run(false), run(false)]);
    assert.deepEqual(results.map(r => r.credits_charged), [1, 0]);
    assert.equal((await run(false)).credits_charged, 0);
    assert.equal((await run(true)).credits_charged, 1);
    assert.equal(reads, 2);
    assert.equal(charged, 2);
});

test('primary timeout alerts, then provider cache hit is free and preserves cursor', async t => {
    const original = process.env.SCRAPE_CREATORS_API_KEY;
    process.env.SCRAPE_CREATORS_API_KEY = 'fixture';
    t.after(() => {
        if (original === undefined) delete process.env.SCRAPE_CREATORS_API_KEY;
        else process.env.SCRAPE_CREATORS_API_KEY = original;
    });
    let request, alert;
    t.mock.method(global, 'fetch', async url => {
        request = url;
        return { ok: true, json: async () => ({ data: { user: account }, credits_charged: 0, cursor: 'abc' }) };
    });
    const lookup = createProfileLookup({
        readPage: async () => { throw Object.assign(Error('secret'), { code: 'ERR_CANCELED' }); },
        notify: event => { alert = event; }, remember: () => {}
    });
    const value = await lookup('example', true, '3d', assert.fail);
    assert.equal(value.credits_charged, 0);
    assert.equal(value.cursor, 'abc');
    assert.equal(request.pathname, '/v1/instagram/profile');
    assert.equal(request.searchParams.get('cache_max_age'), '3d');
    assert.equal(request.searchParams.get('trim'), 'true');
    assert.equal(alert.handle, 'example');
    assert.equal(alert.statusCode, 'Timeout');
    assert.doesNotMatch(JSON.stringify(alert), /secret/);
});

test('capacity failure bypasses fallback, invalid fallback is never charged', async () => {
    const busy = createProfileLookup({
        readPage: async () => { throw new ProfileBusyError(); }, fallback: assert.fail, notify: assert.fail
    });
    await assert.rejects(busy('example', false, '7d'), ProfileBusyError);
    const invalid = createProfileLookup({ readPage: async () => null, browser: async () => null,
        fallback: async () => ({ user: { ...account, username: 'wrong' } }), notify: () => {} });
    await assert.rejects(invalid('example', false, '7d', assert.fail), /Invalid Instagram/);
});
