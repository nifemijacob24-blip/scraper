const test = require('node:test');
const assert = require('node:assert/strict');
const { parseShortcode, parseEmbed } = require('../scrapers/instagram-post');
const { createPostLookup } = require('./instagram-post');
const { ProfileBusyError } = require('./instagram-capacity');
const { universalCacheMiddleware } = require('../../cacheMiddleware');
const { publicApiErrors } = require('../utils/public-api-errors');
const { postDetails } = require('../instagram/post');
const { parsePostPage } = require('../scrapers/instagram-post-page');
const { IncomingMessage, ServerResponse } = require('node:http');
const express = require('express');

const shortcode = 'AB_cd-123';
const media = { shortcode, id: '4055090797571578791', __typename: 'GraphImage',
    display_url: 'https://example.org/image', display_resources: [], is_video: false,
    owner: { username: 'fixture' }, edge_media_to_caption: { edges: [] }, edge_liked_by: { count: 2 } };
const data = { xdt_shortcode_media: media };
const options = { primary: 'two', backup: 'one', backupName: 'Rayobyte', fallback: assert.fail, notify: assert.fail };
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
    assert.deepEqual(attempts, ['Rayobyte', 'Decodo', 1]);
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

const endpoint = '/v1/instagram/post';
const env = { RAYOBYTE_PROXY_URL: 'ray', PROXY_URL: 'dec', OXYLABS_PROXY_URL: 'legacy' };
const partial = '<script>PolarisEmbedSimple</script>';
const post = {
    code: shortcode, pk: media.id, user: { username: 'fixture', is_private: false },
    media_type: 1, display_uri: media.display_url, caption: { text: 'caption' }, comment_count: 0
};
function script(payload) {
    return '<script type="application/json">' + JSON.stringify({ require: [[null, null, [], [payload]]] }) + '</script>';
}
function page(patch = {}, root = {}) {
    return script({ __bbox: { result: { data: { xig_polaris_media: {
        pk: media.id, code: shortcode, if_not_gated_logged_out: { ...post, ...patch }, ...root
    } } } } });
}
function missing(code) {
    return script({ initialRouteInfo: { route: {
        canonicalRouteName: 'comet.igweb.PolarisErrorRoute', url: '/p/' + code + '/',
        rootView: { props: { page_type: 'MEDIA', show_lox_redesigned_404_page: true } }
    } } });
}

test('GET /v1/instagram/post tries Rayobyte, Decodo, then managed and skips absent or duplicate gateways', async () => {
    for (const [settings, expected] of [[env, ['ray', 'dec']], [{}, []], [{ PROXY_URL: 'dec' }, ['dec']],
        [{ ...env, PROXY_URL: 'ray' }, ['ray']], [{ RAYOBYTE_PROXY_URL: 'ray' }, ['ray']]]) {
        const seen = [];
        const lookup = createPostLookup({ env: settings, notify: () => { throw Error('offline'); },
            read: async (_, proxy) => { seen.push(proxy); throw Error('offline'); },
            fallback: async () => { seen.push('managed'); return { data }; } });
        await lookup({ shortcode }, n => seen.push(n));
        assert.deepEqual(seen, [...expected, 'managed', 1]);
    }
});

test('GET /v1/instagram/post recovers an incomplete embed on the same proxy and deadline', async () => {
    const requests = [];
    const lookup = createPostLookup({ env, fallback: assert.fail, read: async (path, proxy, signal) => {
        requests.push([path, proxy, signal]);
        return requests.length === 1 ? partial : page({ media_type: 2, video_versions: [{ url: 'https://example.org/v' }] });
    }, notify: () => {} });
    const reply = await lookup({ shortcode, trim: true }, n => assert.equal(n, 1));
    assert.deepEqual(requests.map(r => r.slice(0, 2)), [['p/' + shortcode + '/embed/', 'ray'], ['p/' + shortcode + '/', 'ray']]);
    assert.ok(requests[0][2] instanceof AbortSignal);
    assert.equal(requests[0][2], requests[1][2]);
    const m = reply.data.xdt_shortcode_media;
    assert.equal(m.id, media.id);
    assert.equal(m.__typename, 'XDTGraphVideo');
    assert.equal(m.edge_media_to_parent_comment.count, 0);
    assert.equal(m.edge_media_preview_like, undefined);
    assert.equal(m.edge_media_to_caption.edges[0].node.text, 'caption');
    const caption = 'braces }); and "quotes"';
    const changed = embed({ ...media, edge_media_to_caption: { edges: [{ node: { text: caption } }] } })
        .replace('s.handle(', 's.handle({}); other.handle( ').replace(';requireLazy()', '');
    assert.equal(parseEmbed(changed, shortcode).xdt_shortcode_media.edge_media_to_caption.edges[0].node.text, caption);
});

test('public page validates the full carousel, matching root and unrestricted owner before billing', () => {
    const video = { ...post, pk: '1234', media_type: 2, video_versions: [{ url: 'https://example.org/v' }] };
    const carousel = { media_type: 8, carousel_media_count: 2, carousel_media: [post, video] };
    const m = parsePostPage(page(carousel), shortcode).xdt_shortcode_media;
    assert.deepEqual(m.edge_sidecar_to_children.edges.map(e => e.node.id), [post.pk, '1234']);
    for (const html of [page({ ...carousel, carousel_media_count: 3 }), page({ ...carousel, carousel_media: [post, post] }),
        page({ ...carousel, carousel_media: [post, { ...video, video_versions: [] }] }), page({ code: 'other' }),
        page({}, { pk: '1' }), page({}, { gating_ruling: 'blocked' }), page({ user: { username: 'x', is_private: true } }),
        missing('wrong'), '<html>404</html>']) assert.equal(parsePostPage(html, shortcode), undefined);
});

test('GET /v1/instagram/post requires independent 404s and keeps both gateways available', async () => {
    const calls = [], alerts = [];
    let found = false;
    const lookup = createPostLookup({ env, notify: e => alerts.push(e), fallback: assert.fail, read: async (path, proxy) => {
        calls.push(proxy);
        if (found && proxy === 'dec') return embed();
        return path.endsWith('embed/') ? partial : missing(shortcode);
    } });
    for (let i = 0; i < 4; i++) await assert.rejects(lookup({ shortcode }, assert.fail), { statusCode: 404 });
    found = true;
    await lookup({ shortcode }, n => assert.equal(n, 1));
    assert.equal(calls.length, 19);
    assert.deepEqual(calls.slice(-3), ['ray', 'ray', 'dec']);
    assert.deepEqual(alerts, []);
    const blocked = createPostLookup({ env, read: async () => embed(media, true), notify: () => {}, fallback: assert.fail });
    await assert.rejects(blocked({ shortcode }, assert.fail), { statusCode: 404 });
});

test('GET /v1/instagram/post managed cooldown is isolated and recovers after five minutes', async () => {
    let clock = 100, calls = 0;
    const alerts = [];
    const lookup = createPostLookup({ env: {}, now: () => clock, notify: e => alerts.push(e), fallback: async () => {
        if (++calls <= 3) throw Error('secret');
        return { data };
    } });
    for (let i = 0; i < 3; i++) await assert.rejects(lookup({ shortcode }, assert.fail));
    await assert.rejects(lookup({ shortcode }, assert.fail), { statusCode: 503 });
    assert.equal(calls, 3);
    await lookup({ shortcode, region: 'US' }, () => {});
    clock += 300001;
    await lookup({ shortcode }, () => {});
    assert.equal(calls, 5);
    assert.doesNotMatch(JSON.stringify(alerts), /secret/);
});

test('GET /v1/instagram/post HTTP errors are safe and free, successful recovery charges once', async () => {
    const app = express(), costs = [], logs = [], alerts = [];
    const notify = e => alerts.push(e);
    const lookup = createPostLookup({ env, notify, read: async path => {
        if (path.includes('Dgtp-B-CvDK')) return path.endsWith('embed/') ? partial : missing('Dgtp-B-CvDK');
        if (path.includes('busy')) throw new ProfileBusyError();
        if (path.includes('failed')) throw Error('secret');
        return embed();
    }, fallback: async () => { throw Object.assign(Error('ScrapeCreators secret'), { name: 'TimeoutError' }); } });
    app.use('/v1', publicApiErrors, universalCacheMiddleware);
    app.get(endpoint, (req, res, next) => { req.user = { credits: 5 }; next(); }, postDetails({
        lookup, notify, instagramCacheAges: new Set(['1d']),
        chargeProfile: async (user, n) => { costs.push(n); return user.credits - n; },
        logApiRequest: async (_, path, cost, params, status) => logs.push([cost, status])
    }));
    async function send(params, status) {
        const req = new IncomingMessage(null);
        req.method = 'GET';
        req.url = endpoint + '?' + new URLSearchParams(params);
        const res = new ServerResponse(req);
        const raw = await new Promise((resolve, reject) => { res.end = resolve; app.handle(req, res, reject); });
        const body = JSON.parse(raw);
        assert.equal(res.statusCode, status);
        assert.equal(res.getHeader('cache-control'), 'private, no-store');
        if (status === 503) assert.equal(res.getHeader('retry-after'), '5');
        assert.doesNotMatch(JSON.stringify(body), /secret|scrapecreators|rayobyte|decodo/i);
        assert.equal(body.credits_charged, status === 200 ? 1 : 0);
        return body;
    }
    await send({ shortcode, trim: 'bad' }, 400);
    await send({ shortcode, download_media: 'true' }, 403);
    await send({ shortcode: 'Dgtp-B-CvDK' }, 404);
    await send({ shortcode: 'busy' }, 503);
    await send({ shortcode: 'failed' }, 504);
    assert.equal((await send({ shortcode, download_media: 'false' }, 200)).credits_remaining, 4);
    assert.deepEqual(costs, [1]);
    assert.deepEqual(logs, [[0, 403], [0, 404], [0, 503], [0, 504], [1, 200]]);
    assert.deepEqual(alerts.map(e => e.stage), ['Queue', 'Rayobyte', 'Decodo', 'ScrapeCreators', 'Endpoint']);
    assert.doesNotMatch(JSON.stringify(alerts), /secret/);
});
