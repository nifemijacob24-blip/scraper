const test = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const axios = require('axios');
const { once } = require('node:events');
const { channelDetails } = require('../youtube/channel');
const { parseTarget, parseDocument, normalizeChannel, fromPage } = require('../scrapers/youtube');
const { createChannelLookup } = require('./youtube-channel');
const { createProfileDebit } = require('./instagram-profile-credits');
const { createQueue, ProfileBusyError } = require('./instagram-capacity');
const { publicApiErrors, unexpectedApiError } = require('../utils/public-api-errors');
const { universalCacheMiddleware } = require('../../cacheMiddleware');

const id = 'UC' + 'A'.repeat(22);
const target = parseTarget({ handle: '@Sample' });
const user = { id: 'one', credits: 201 };
const env = { PROXY_URL: 'primary', RAYOBYTE_PROXY_URL: 'backup', OXYLABS_PROXY_URL: 'legacy',
    SCRAPE_CREATORS_API_KEY: 'fixture' };
const avatar = { image: { sources: [{ url: 'https://yt3.ggpht.com/p', width: 160, height: 160 }] } };
const channel = { channelId: id, handle: '@Sample', channel: 'https://www.youtube.com/@Sample',
    name: 'Sample', avatar, subscriberCountText: '1.23M subscribers', description: 'ScrapeCreators tutorial' };
const charge = (account, amount) => account.credits - amount;
const provider = { ...channel, success: true, credits_remaining: 999, debug: 'secret', credits_charged: 47 };
const fixture = options => createChannelLookup({ env, read: async () => channel, fallback: assert.fail,
    notify: () => {}, ...options });

function documentData() {
    return {
        metadata: { channelMetadataRenderer: { externalId: id, title: 'Sample', vanityChannelUrl: channel.channel,
            avatar: { thumbnails: avatar.image.sources }, description: 'Video with 333 views', keywords: ['Hello'] } },
        header: { pageHeaderRenderer: { content: { pageHeaderViewModel: {
            metadata: { contentMetadataViewModel: { metadataRows: [{ metadataParts: [
                { text: { content: '1.23M subscribers' } }, { text: { content: '10 videos' } }
            ] }] } }
        } } } },
        contents: { videoRenderer: { viewCountText: '333 views', country: 'Wrong', url: 'https://other.test/' } }
    };
}

test('normalizes IDs, handle aliases, Unicode, known URLs and legacy forms', () => {
    assert.deepEqual(parseTarget({ q: 'Sample' }), target);
    assert.deepEqual(parseTarget({ url: 'https://m.youtube.com/@Sample/about?x=1' }), target);
    assert.deepEqual(parseTarget({ q: 'https://youtube.com/channel/' + id + '/videos' }), parseTarget({ q: id }));
    assert.equal(parseTarget({ channelId: id, handle: 'Sample' }).value, id);
    assert.equal(parseTarget({ url: 'https://youtube.com/@%E7%8C%AB' }).value, '@猫');
    for (const path of ['/c/Legacy', '/user/Legacy']) {
        const alias = parseTarget({ url: 'https://youtube.com' + path });
        assert.equal(alias.path, path);
        assert.throws(() => normalizeChannel(channel, alias));
        assert.equal(normalizeChannel({ ...channel, ownerUrls: [alias.value] }, alias).channelId, id);
    }
    for (const query of [{}, { handle: 'ab' }, { handle: '@@Sample' }, { url: 'https://youtube.com/watch?v=x' },
        { channelId: 'UC123' }, { handle: '.abc' }, { handle: 'example-' }, { q: 'https://youtube.com.evil/@Sample' },
        { url: 'https://me@youtube.com/@Sample' }, { url: 'https://youtube.com/@Sample%2Fmore' }]) {
        assert.equal(parseTarget(query), undefined);
    }
});

test('only channel statistics and selected profile fields survive normalization', () => {
    const data = documentData();
    const raw = fromPage(data);
    const profile = normalizeChannel(raw, target);
    assert.equal(profile.subscriberCount, 1230000);
    assert.equal(profile.videoCount, 10);
    assert.equal(profile.viewCount, null);
    assert.equal(profile.country, null);
    assert.deepEqual(profile.links, []);
    assert.equal(normalizeChannel({ ...raw, subscriberCountText: null }, target).subscriberCount, null);
    assert.equal(normalizeChannel({ ...raw, videoCountText: 'No videos' }, target).videoCount, 0);
    assert.throws(() => fromPage(data, { channelId: 'different' }));
    assert.throws(() => parseDocument('<title>Sign in</title>'));
    assert.throws(() => parseDocument('var ytInitialData = {"alerts":[{"alertRenderer":{"type":"ERROR","text":{"simpleText":"This channel does not exist."}}}]};</script>'), { statusCode: 404 });
    assert.throws(() => normalizeChannel(channel, parseTarget({ channelId: 'UC' + 'B'.repeat(22) })));
});

test('public HTTP reads the advertised About data on the same proxy without fetching media', async t => {
    const data = documentData();
    data.header.description = { continuationItemRenderer: { continuationEndpoint: { continuationCommand: { token: 'opaque' } } } };
    const html = '<script>{"INNERTUBE_CLIENT_VERSION":"2.123.456"}</script><script>window["ytInitialData"] = ' +
        JSON.stringify(data, null, 2) + ';</script>';
    let agent;
    t.mock.method(axios, 'get', async (url, options) => {
        assert.equal(url, 'https://www.youtube.com/@Sample?hl=en');
        assert.equal(options.proxy, false);
        assert.equal(options.maxRedirects, 0);
        assert.ok(options.maxContentLength && options.signal);
        agent = options.httpsAgent;
        return { data: html, status: 200, headers: { 'content-type': 'text/html' } };
    });
    t.mock.method(axios, 'post', async (url, body, options) => {
        assert.equal(options.httpsAgent, agent);
        assert.equal(body.continuation, 'opaque');
        assert.equal(body.context.client.clientVersion, '2.123.456');
        assert.match(url, /^https:\/\/www\.youtube\.com\/youtubei\/v1\/browse/);
        const urlCommand = { urlEndpoint: { url: '/redirect?q=https%3A%2F%2Fx.com%2Fsample' } };
        const link = { commandRuns: [{ onTap: { innertubeCommand: urlCommand } }] };
        return { data: { onResponseReceivedEndpoints: [{ aboutChannelViewModel: {
            channelId: id, joinedDateText: { content: 'Joined Mar 1, 2010' }, viewCountText: '4,333,333,333 views',
            country: 'Nigeria', links: [{ channelExternalLinkViewModel: { link } }]
        } }] } };
    });
    const lookup = createChannelLookup({ env: { PROXY_URL: 'http://primary.test:8080' }, notify: () => {} });
    const result = await lookup(target, undefined, user, charge);
    assert.equal(result.viewCount, 4333333333);
    assert.equal(result.joinedDateText, 'Joined Mar 1, 2010');
    assert.equal(result.twitter, 'https://x.com/sample');
    assert.equal(result.country, 'Nigeria');
    assert.equal(result.credits_remaining, 200);
});

test('consent redirects stop at the boundary and legacy redirects require a verified channel', async t => {
    let redirect = 'https://consent.youtube.com/m';
    const calls = [];
    t.mock.method(axios, 'get', async url => {
        calls.push(url);
        if (url.includes('/user/')) return { status: 302, headers: { location: redirect } };
        return { status: 200, headers: { 'content-type': 'text/html' },
            data: '<script>var ytInitialData = ' + JSON.stringify(documentData()) + ';</script>' };
    });
    const lookup = createChannelLookup({ env: { PROXY_URL: 'http://primary.test:8080' }, notify: () => {} });
    const alias = parseTarget({ url: 'https://youtube.com/user/Old' });
    await assert.rejects(lookup(alias, undefined, user, assert.fail), { statusCode: 502 });
    assert.equal(calls.length, 1);
    redirect = '/@Other';
    await assert.rejects(lookup(alias, undefined, user, assert.fail), { statusCode: 502 });
    redirect = '/@Sample';
    assert.equal((await lookup(alias, undefined, user, charge)).channelId, id);
    assert.ok(calls.every(url => url.startsWith('https://www.youtube.com/')));
});

test('partial and mismatched results fail over in order, only valid final results are billed', async () => {
    const calls = [], warnings = [];
    const lookup = fixture({
        read: async (_, proxy) => {
            calls.push(proxy);
            return proxy === 'primary' ? { ...channel, handle: '@Other' } : { ...channel, avatar: null };
        },
        fallback: async () => { calls.push('paid'); return provider; },
        notify: event => warnings.push(event.stage)
    });
    const result = await lookup(target, undefined, user, (account, cost) => { calls.push(cost); return charge(account, cost); });
    assert.deepEqual(calls, ['primary', 'backup', 'paid', 1]);
    assert.deepEqual(warnings, ['Decodo', 'Rayobyte']);
    assert.equal(result.credits_remaining, 200);
    assert.equal(result.credits_charged, 1);
    assert.equal(result.debug, undefined);
    assert.equal(result.description, channel.description);
});

test('Rayobyte channel requests use US only on untargeted gateways and leave other routes unchanged', async () => {
    const gateway = 'http://fixture:sample%40value@us-east.gw.rayobyte.com:8000';
    for (const proxy of [gateway, gateway.replace('value', 'value-country-CA'),
        gateway.replace('value', 'value-session-abc'), gateway.replace('us-east.gw.', 'custom.')]) {
        const settings = { ...env, RAYOBYTE_PROXY_URL: proxy };
        const calls = [];
        const lookup = fixture({ env: settings, read: async (_, value) => {
            calls.push(value);
            if (value === 'primary') throw Error('offline');
            return channel;
        } });
        const result = await lookup(target, undefined, user, charge);
        assert.equal(result.credits_charged, 1);
        assert.deepEqual(calls, ['primary', proxy === gateway ? gateway.replace('value', 'value-country-US') + '/' : proxy]);
        assert.equal(settings.RAYOBYTE_PROXY_URL, proxy);
    }
});

test('single backup slot, independent modes, cooldown and success reset', async () => {
    let clock = 1, recovered = false;
    const calls = [];
    const lookup = fixture({ now: () => clock, read: async (_, proxy) => {
        calls.push(proxy);
        if (!recovered && proxy === 'primary') throw Error('secret');
        return channel;
    } });
    const read = () => lookup(target, undefined, user, charge);
    for (let i = 0; i < 4; i++) await read();
    assert.deepEqual(calls, ['primary', 'backup', 'primary', 'backup', 'primary', 'backup', 'backup']);
    await lookup(parseTarget({ channelId: id }), undefined, user, charge);
    assert.deepEqual(calls.slice(-2), ['primary', 'backup']);
    clock += 300000;
    recovered = true;
    await read();
    assert.equal(calls.at(-1), 'primary');
    recovered = false;
    await read();
    await read();
    recovered = true;
    await read();
    assert.equal(calls.at(-1), 'primary');

    for (const backup of ['primary', undefined]) {
        const attempts = [];
        const fail = fixture({ env: { ...env, RAYOBYTE_PROXY_URL: backup },
            read: async (_, proxy) => { attempts.push(proxy); throw Error('bad'); },
            fallback: async () => ({ ...provider, subscriberCountText: undefined }) });
        await assert.rejects(fail(target, undefined, user, assert.fail), { statusCode: 502 });
        assert.deepEqual(attempts, backup ? ['primary'] : ['primary', 'legacy']);
    }
});

test('404 and queue pressure stop retries, managed failures cool down too', async () => {
    for (const error of [Object.assign(Error(), { response: { status: 404 } }), new ProfileBusyError()]) {
        let calls = 0;
        const lookup = fixture({ read: async () => { calls++; throw error; } });
        await assert.rejects(lookup(target, undefined, user, assert.fail), error instanceof ProfileBusyError ? ProfileBusyError : { statusCode: 404 });
        assert.equal(calls, 1);
    }
    let paid = 0;
    const lookup = fixture({ env: { SCRAPE_CREATORS_API_KEY: 'fixture' },
        fallback: async () => { paid++; throw Error('secret'); } });
    for (let i = 0; i < 4; i++) await assert.rejects(lookup(target, undefined, user, assert.fail));
    assert.equal(paid, 3);
});

test('cache is opt-in, respects requested age and is never seeded by a failed debit', async () => {
    let count = 0, clock = 1;
    const lookup = fixture({ now: () => clock, read: async () => ({ ...channel, name: String(++count) }) });
    const get = age => lookup(target, age, user, charge);
    await assert.rejects(lookup(target, '1d', user, async () => { throw Error('debit'); }));
    assert.equal((await get()).name, '2');
    assert.equal((await get('7d')).name, '3');
    assert.equal((await get()).name, '4');
    clock += 2 * 86400000;
    const hit = await get('3d');
    assert.equal(hit.name, '3');
    assert.equal(hit.cached, true);
    assert.equal(hit.credits_charged, 0);
    assert.equal((await get('1d')).name, '5');
    assert.equal((await get('1d')).cached_at, new Date(clock).toISOString());
});

test('provider hits are free without renewing their age or copying provider balances', async t => {
    const calls = [];
    t.mock.method(axios, 'get', async (url, { params }) => {
        calls.push(params);
        return { data: { ...provider, cached_at: '2025-04-01T00:00:00.000Z',
            ...(calls.length === 1 ? { credits_charged: 0 } : { cached: true }) } };
    });
    const lookup = createChannelLookup({ env: { SCRAPE_CREATORS_API_KEY: 'fixture' },
        notify: () => {}, now: () => Date.parse('2025-04-03T00:00:00Z') });
    for (const age of [undefined, '3d', '3d']) {
        const result = await lookup(target, age, user, assert.fail);
        assert.equal(result.credits_charged, 0);
        assert.equal(result.credits_remaining, 201);
        assert.equal(result.cached_at, '2025-04-01T00:00:00.000Z');
    }
    assert.deepEqual(calls, [{ handle: '@Sample' }, ...Array(2).fill({ handle: '@Sample', cache_max_age: '3d' })]);
    await assert.rejects(lookup(target, '1d', user, assert.fail), { statusCode: 502 });
});

test('duplicates share only identical freshness policies and receive their own balances', async () => {
    let reads = 0, debits = 0;
    const lookup = fixture({ read: async () => { reads++; return channel; } });
    const get = (account, age, key = target) => lookup(key, age, account, (u, amount) => {
        debits++;
        return charge(u, amount);
    });
    const results = await Promise.all([get(user), get(user, undefined, parseTarget({ q: 'sample' })),
        get({ id: 'two', credits: 17 }), get(user, '1d'), get(user, '3d')]);
    assert.equal(reads, 3);
    assert.equal(debits, 3);
    assert.deepEqual(results.map(r => [r.credits_charged, r.credits_remaining]), [[1,200],[0,200],[0,17],[1,200],[1,200]]);
});

test('concurrent distinct lookups compete for the last credit with conditional updates', async () => {
    let balance = 1;
    const db = { from(table) {
        assert.equal(table, 'profiles');
        return {
            update(change) { this.change = change; return this; },
            eq(key, value) { this[key] = value; return this; },
            select() {
                if (!this.change) return this;
                if (this.credits !== balance) return { data: [] };
                assert.equal(this.id, 'one');
                balance = this.change.credits;
                return { data: [{ credits: balance }] };
            },
            single: async () => ({ data: { credits: balance } })
        };
    } };
    const lookup = fixture();
    const debit = createProfileDebit(db);
    const results = await Promise.allSettled(['1d', '3d'].map(age => lookup(target, age, { ...user, credits: 1 }, debit)));
    assert.equal(results[0].value.credits_remaining, 0);
    assert.equal(results[1].reason.statusCode, 403);
    assert.equal(balance, 0);
});

async function httpFixture(t, lookup, debit = charge) {
    const app = express();
    const logs = [], thresholds = [];
    app.use('/v1', publicApiErrors, (req, res, next) => {
        req.user = { id: 'one', credits: Number(req.get('balance')) };
        res.on('finish', () => { if (!res.locals.profileLogged) logs.push('duplicate'); });
        next();
    }, universalCacheMiddleware);
    app.get('/v1/youtube/channel', channelDetails({
        lookup, chargeProfile: debit,
        sequenzy: { trackCreditDepletion: (_, value) => thresholds.push(value) },
        logApiRequest: async (_, ...args) => logs.push(args)
    }));
    app.use('/v1', unexpectedApiError);
    const server = app.listen(0, '127.0.0.1');
    t.after(() => server.close());
    await once(server, 'listening');
    const send = async (query, credits = 201) => {
        const res = await fetch('http://127.0.0.1:' + server.address().port + '/v1/youtube/channel?' + query,
            { headers: { balance: String(credits) } });
        assert.equal(res.headers.get('cache-control'), 'private, no-store');
        const body = await res.json();
        if (!res.ok) {
            assert.equal(body.success, false);
            assert.equal(body.credits_charged, 0);
            assert.doesNotMatch(JSON.stringify(body), /secret|https:|Decodo|Rayobyte|ScrapeCreators/i);
        }
        return { status: res.status, body, retry: res.headers.get('retry-after') };
    };
    return { send, logs, thresholds };
}

test('HTTP validation, billing, private caching, depletion and one sanitized log per request', async t => {
    let attempts = 0;
    const { send, logs, thresholds } = await httpFixture(t, fixture({ read: async () => { attempts++; return channel; } }));
    for (const query of ['', 'handle=x&handle=y', 'url=https://evil.test/secret', 'handle=Sample&cache_max_age=2d']) {
        const { status, body } = await send(query);
        assert.equal(status, 400);
        assert.match(body.error, query.includes('cache') ? /1d.*30d/ : /channelId.*q/);
    }
    const low = await send('handle=Sample', 0);
    assert.equal(low.status, 403);
    assert.match(low.body.error, /requires 1 credit/);
    assert.equal(attempts, 0);
    const url = 'url=https://youtube.com/@Sample?token=secret&cache_max_age=1d';
    const first = await send(url);
    assert.equal(first.body.credits_remaining, 200);
    assert.equal(first.body.credits_charged, 1);
    const second = await send(url, 17);
    assert.equal(second.body.credits_remaining, 17);
    assert.equal(second.body.credits_charged, 0);
    assert.equal(attempts, 1);
    assert.deepEqual(thresholds, [200]);
    assert.equal(logs.length, 7);
    assert.doesNotMatch(JSON.stringify(logs), /secret/);
    assert.deepEqual(logs.at(-1), ['/v1/youtube/channel', 0, { handle: '@Sample', cache_max_age: '1d' }, 200]);
});

test('HTTP overload returns Retry-After without starting paid work or affecting provider health', async t => {
    const run = createQueue(1, 0, 50);
    const gate = Promise.withResolvers();
    const active = run(() => gate.promise);
    const alerts = [];
    let calls = 0;
    const lookup = fixture({ run, read: async () => { calls++; return channel; }, notify: event => alerts.push(event) });
    const { send } = await httpFixture(t, lookup);
    for (let i = 0; i < 3; i++) {
        const busy = await send('handle=Sample');
        assert.equal(busy.status, 503);
        assert.equal(busy.retry, '5');
        assert.match(busy.body.error, /5 seconds/);
    }
    assert.equal(calls, 0);
    assert.deepEqual(alerts.map(a => a.stage), ['Queue', 'Queue', 'Queue']);
    gate.resolve();
    await active;
    assert.equal((await send('handle=Sample')).body.credits_charged, 1);
    assert.equal(calls, 1);
});

test('upstream auth, quota, timeout, missing content and failed debit have safe HTTP responses', async t => {
    let status;
    const fail = async () => { throw Object.assign(Error('https://secret.test ScrapeCreators'), { response: { status } }); };
    const lookup = fixture({ read: async () => status === 200 ? channel : fail(), fallback: fail,
        now: () => Date.now() + status * 1000000, notify: async () => { throw Error('offline'); } });
    const { send } = await httpFixture(t, lookup, async () => {
        throw Object.assign(Error('secret'), { statusCode: 403 });
    });
    for (const [code, expected] of [[200, 403], [401, 502], [403, 502], [404, 404], [429, 429], [504, 504]]) {
        status = code;
        const response = await send('q=Sample');
        assert.equal(response.status, expected);
        if (code === 504) assert.match(response.body.error, /timed out/);
        if (code === 200) assert.match(response.body.error, /1 credit/);
    }
});

test('Discord groups safe per-stage alerts independently of the final outage', async t => {
    const original = process.env.DISCORD_WEBHOOK_URL;
    process.env.DISCORD_WEBHOOK_URL = 'https://discord.com/api/webhooks/fixture/test';
    t.after(() => {
        if (original === undefined) delete process.env.DISCORD_WEBHOOK_URL;
        else process.env.DISCORD_WEBHOOK_URL = original;
    });
    const sent = [];
    t.mock.method(global, 'fetch', async (_, options) => {
        sent.push(JSON.parse(options.body).embeds[0]);
        return { ok: true };
    });
    const fail = async () => { throw Error('secret https://private.test'); };
    const lookup = createChannelLookup({ env, read: fail, fallback: fail });
    for (let i = 0; i < 2; i++) await assert.rejects(lookup(target, undefined, user, assert.fail));
    assert.equal(sent.length, 4);
    for (const [index, stage] of ['Decodo', 'Rayobyte', 'ScrapeCreators', 'Endpoint'].entries()) {
        assert.ok(sent[index].title.includes(stage));
        assert.match(sent[index].title, /\/v1\/youtube\/channel$/);
        assert.match(JSON.stringify(sent[index]), /YouTube.*GET/s);
        assert.doesNotMatch(JSON.stringify(sent[index]), /secret|https:|Sample/);
    }
});
