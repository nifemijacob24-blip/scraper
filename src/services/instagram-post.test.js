const test = require('node:test');
const assert = require('node:assert/strict');
const { parseShortcode, parseEmbed } = require('../scrapers/instagram-post');
const { createPostLookup } = require('./instagram-post');
const { ProfileBusyError } = require('./instagram-capacity');
const { universalCacheMiddleware } = require('../../cacheMiddleware');

const shortcode = 'AB_cd-123';
const media = { shortcode, id: '4055090797571578791', __typename: 'GraphImage',
    display_url: 'https://example.org/image', display_resources: [], is_video: false,
    owner: { username: 'fixture' }, edge_media_to_caption: { edges: [] }, edge_liked_by: { count: 2 } };
const data = { xdt_shortcode_media: media };
const options = { primary: 'one', backup: 'two', backupName: 'Rayobyte', fallback: assert.fail, notify: assert.fail };
function embed(item = media, blocked = false) {
    const contextJSON = JSON.stringify({ context: { shortcode, copyright_blocked: blocked },
        gql_data: { shortcode_media: item } });
    const body = { require: [['PolarisEmbedSimple', 'init', [], [{ contextJSON }]]] };
    return '<script>s.handle(' + JSON.stringify(body) + ');requireLazy()</script>';
}

test('case-sensitive shortcodes and Instagram post URLs only', () => {
    for (const input of [shortcode, 'https://www.instagram.com/p/' + shortcode + '/?igsh=abc',
        'https://instagram.com/fixture/reel/' + shortcode, 'https://m.instagram.com/tv/' + shortcode]) {
        assert.equal(parseShortcode(input), shortcode);
    }
    for (const input of [[], '', '../abc', 'https://instagram.com.example/p/abc', 'https://instagram.com/p/a/b']) {
        assert.equal(parseShortcode(input), undefined);
    }
});

test('public images, reels, carousels and trim preserve IDs and available counts', () => {
    const video = { ...media, id: '123', __typename: 'GraphVideo', is_video: true, video_url: 'https://example.org/reel' };
    const carousel = { ...media, __typename: 'GraphSidecar',
        edge_sidecar_to_children: { edges: [{ node: media }, { node: video }] } };
    for (const item of [media, video, carousel]) {
        const post = parseEmbed(embed(item), shortcode, true).xdt_shortcode_media;
        assert.equal(post.id, item.id);
        assert.equal(post.__typename, 'XDT' + item.__typename);
        assert.equal(post.edge_media_preview_like.count, 2);
        assert.equal(post.display_resources, undefined);
        assert.equal(post.video_play_count, undefined);
    }
    for (const html of [embed(media, true), embed({ ...media, shortcode: 'other' }),
        embed({ ...video, video_url: null }), embed({ ...carousel, edge_sidecar_to_children: { edges: [] } }),
        embed({ ...media, owner: { is_private: true, username: 'fixture' } }), '<script>broken</script>']) {
        assert.equal(parseEmbed(html, shortcode), undefined);
    }
});

test('backup recovers, primary cools down, and alerts exclude proxy details', async () => {
    const attempts = [], alerts = [];
    const lookup = createPostLookup({ ...options, notify: e => alerts.push(e), read: async (path, proxy) => {
        attempts.push(proxy);
        if (proxy === 'one') throw Error('secret');
        return embed();
    } });
    for (let i = 0; i < 4; i++) await lookup({ shortcode }, () => {});
    assert.deepEqual(attempts, ['one','two','one','two','one','two','two']);
    assert.equal(alerts.length, 3);
    assert.doesNotMatch(JSON.stringify(alerts), /secret/);
});

test('managed fallback checks identity and charges one credit after both public attempts', async () => {
    const attempts = [];
    const lookup = createPostLookup({ ...options, notify: e => attempts.push(e.stage), read: async () => '',
        fallback: async () => ({ data, credits_charged: 10 }) });
    const result = await lookup({ shortcode }, cost => attempts.push(cost));
    assert.equal(result.credits_charged, 1);
    assert.deepEqual(attempts, ['Decodo', 'Rayobyte', 1]);
    await assert.rejects(lookup({ shortcode: 'other' }, assert.fail), /Invalid post/);
});

test('region and downloads go directly to provider with cache opt-in only', async t => {
    const old = process.env.SCRAPE_CREATORS_API_KEY;
    process.env.SCRAPE_CREATORS_API_KEY = 'fixture';
    t.after(() => {
        if (old === undefined) delete process.env.SCRAPE_CREATORS_API_KEY;
        else process.env.SCRAPE_CREATORS_API_KEY = old;
    });
    const calls = [];
    t.mock.method(global, 'fetch', async url => {
        calls.push(Object.fromEntries(url.searchParams));
        return { ok: true, json: async () => ({ success: true, data, cached: true, credits_remaining: 999 }) };
    });
    const lookup = createPostLookup({ read: assert.fail, notify: assert.fail });
    const result = await lookup({ shortcode, region: 'US' }, assert.fail);
    assert.equal(result.credits_charged, 0);
    assert.equal(result.credits_remaining, undefined);
    for (let i = 0; i < 2; i++) {
        await lookup({ shortcode, trim: true, download_media: true, cache_max_age: '1d' }, assert.fail);
    }
    const url = 'https://www.instagram.com/p/' + shortcode + '/';
    assert.deepEqual(calls[0], { url, region: 'US' });
    assert.deepEqual(calls[1], { url, trim: 'true', download_media: 'true', cache_max_age: '1d' });
    assert.equal(calls.length, 3);
});

test('fresh by default, shared duplicates, cache isolation and failed debit', async () => {
    let cost = 0;
    const lookup = createPostLookup({ ...options, read: async () => embed() });
    const run = (cache_max_age, trim = false) => lookup({ shortcode, cache_max_age, trim }, n => { cost += n; });
    const results = await Promise.all([run(), run(), run('1d')]);
    assert.deepEqual(results.map(r => r.credits_charged), [1, 0, 1]);
    assert.equal((await run('1d')).credits_charged, 0);
    await assert.rejects(lookup({ shortcode, cache_max_age: '1d', trim: true }, () => { throw Error('debit'); }), /debit/);
    await run('1d', true);
    await run();
    assert.equal(cost, 4);
    const res = { set: (k, v) => assert.deepEqual([k, v], ['Cache-Control', 'private, no-store']) };
    assert.equal(universalCacheMiddleware({ path: '/instagram/post' }, res, () => true), true);
});

test('download adds ten once per fresh post, with a balance check before provider work', async () => {
    let calls = 0;
    const debits = [];
    const lookup = createPostLookup({ ...options, fallback: async () => {
        calls++;
        return { data, credits_charged: 1 };
    } });
    const params = { shortcode, download_media: true, cache_max_age: '1d' };
    const run = balance => lookup(params, n => debits.push(n), balance);
    await assert.rejects(run(10), { statusCode: 403 });
    assert.equal(calls, 0);
    const [first, shared] = await Promise.all([run(11), run(1)]);
    assert.equal(first.credits_charged, 11);
    assert.equal(shared.credits_charged, 0);
    assert.equal((await run(1)).credits_charged, 0);
    assert.equal(calls, 1);
    assert.deepEqual(debits, [11]);
    const failed = createPostLookup({ ...options, fallback: async () => ({ data: {} }) });
    await assert.rejects(failed(params, assert.fail, 11), /Invalid post/);
});

test('queue pressure never triggers a managed lookup', async () => {
    const lookup = createPostLookup({ ...options, runLookup: async () => { throw new ProfileBusyError(); } });
    await assert.rejects(lookup({ shortcode }, assert.fail), ProfileBusyError);
});
