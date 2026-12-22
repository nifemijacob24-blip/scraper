const test = require('node:test');
const assert = require('node:assert/strict');
const axios = require('axios');
const express = require('express');
const { createLookup: createService, endpoint } = require('./reddit-details');
const { details } = require('../reddit/details');
const { communityPage, publicFields, snapshot } = require('../scrapers/reddit-details');
const { readBrowserDetails, sidebar } = require('../scrapers/reddit-details-browser');
const { ProfileBusyError } = require('./instagram-capacity');
const { publicApiErrors } = require('../utils/public-api-errors');
const { universalCacheMiddleware } = require('../../cacheMiddleware');

const env = { PROXY_URL: 'a', RAYOBYTE_PROXY_URL: 'b', OXYLABS_PROXY_URL: 'c' };
const createLookup = options => createService({ daily: async () => null, read: async () => null, directory: async () => ({ data: [] }), ...options });
const data = publicFields('javascript', { subreddit_id: 't5_2qh30', display_name: 'JavaScript',
    subscribers: 20, created_at: '2008-01-25T06:32:16.000Z', rules: 'Be kind' });
const user = { id: 1, credits: 10 };
const configured = { ...env, SCRAPE_CREATORS_API_KEY: 'mock-key' };
const managed = { ...data, success: true, weekly_active_users: 100, weekly_contributions: 0,
    rules: 'Be kind', credits_remaining: 9999, credits_charged: 1, debug: 'secret' };
const blocked = () => { throw Object.assign(Error('secret'), { response: { status: 403 } }); };

const day = 86400000;
const record = {
    id: '2qh30', name: 't5_2qh30', display_name: 'javascript', created_utc: 1201242736,
    retrieved_on: 1795464412, subscribers: 2457354, public_description: 'Community',
    subreddit_type: 'public', over18: false, quarantine: false,
    description: '**[Subreddit Guidelines](http://www.reddit.com/r/javascript/wiki/index)**\n***\nOther links',
    community_icon: 'icon', _meta: { num_posts: 3000 }
};
const recorded = record.retrieved_on * 1000;

test('GET ' + endpoint + ' only offers dated public profiles with matching identity and usable guidelines', () => {
    const sample = changes => snapshot('JavaScript', { data: [{ ...record, ...changes }] }, recorded + 30 * day, 30 * day);
    const { data: profile, time } = sample({});
    assert.equal(time, recorded);
    assert.equal(profile.rules, '[Subreddit Guidelines](https://www.reddit.com/r/javascript/wiki/index)');
    assert.equal(profile.description, 'Community');
    assert.equal(profile.weekly_contributions, null);
    assert.equal(profile.weekly_active_users, null);
    assert.equal(profile.icon_img, 'icon');
    assert.equal(profile._meta, undefined);
    assert.equal(sample({ description: '# Rules\n1. Be kind\n# Resources\nOther' }).data.rules, '1. Be kind');
    for (const change of [{ retrieved_on: record.retrieved_on - 1 }, { retrieved_on: null },
        { retrieved_on: record.retrieved_on + 31 * 86400 }, { quarantine: true }, { over18: true },
        { subreddit_type: 'private' }, { description: '[Rules](https://example.com/r/javascript/about/rules)' },
        { description: '[Rules](/r/other/wiki/index)' }, { description: '' }]) assert.equal(sample(change), undefined);
    assert.throws(() => sample({ display_name: 'other' }));
    assert.throws(() => sample({ id: 'wrong' }));
    assert.throws(() => sample({ subscribers: null }));
});

test('GET ' + endpoint + ' exact-age directory hits are free, never retimed, and isolated from fresh lookups', async t => {
    let now = recorded + 27 * day;
    const requests = [];
    t.mock.method(axios, 'get', async (url, options) => {
        requests.push([url, options.params]);
        return { data: { data: [record] } };
    });
    let live = 0, debits = 0, paid = 0;
    const lookup = createService({ env: { PROXY_URL: 'http://primary.example', SCRAPE_CREATORS_API_KEY: 'mock' },
        now: () => now, daily: async () => null, read: async () => null, browser: async () => { live++; return data; }, notify: () => {},
        fallback: () => { paid++; return managed; } });
    const get = age => lookup('javascript', age, user, async () => { debits++; return 9; });
    const [dated, duplicate, fresh] = await Promise.all([get('30d'), get('30d'), get()]);
    assert.equal(dated.cached_at, new Date(recorded).toISOString());
    assert.equal(dated.cached, true);
    assert.equal(dated.credits_remaining, user.credits);
    assert.equal(dated.credits_charged, 0);
    assert.deepEqual(duplicate, dated);
    assert.equal(fresh.cached, false);
    assert.deepEqual(requests, [['https://arctic-shift.photon-reddit.com/api/subreddits/search', { subreddit: 'javascript' }]]);
    assert.equal((await get('14d')).cached, false);
    now += 31 * day;
    assert.equal((await get('30d')).cached, false);
    assert.deepEqual([requests.length, live, debits, paid], [3, 3, 3, 0]);
});

test('GET ' + endpoint + ' a missing directory entry is not a missing community', async () => {
    const calls = [];
    const lookup = createLookup({ env: configured, now: () => recorded + day,
        directory: async (_, proxy) => {
            calls.push(proxy);
            if (proxy === 'a') throw Object.assign(Error(), { response: { status: 404 } });
            return { data: [record] };
        }, browser: blocked, notify: () => {}, fallback: () => assert.fail('Unexpected fallback') });
    const hit = await lookup('javascript', '1d', user, () => assert.fail('Unexpected debit'));
    assert.equal(hit.cached, true);
    assert.deepEqual(calls, ['a', 'b']);
});

const oldPage = `
    <meta name="description" content="JavaScript news">
    <div class="side"><div class="titlebox">
        <h1 class="redditname"><a>JavaScript</a></h1>
        <span class="subscribers"><span class="number">12,345</span></span>
        <div class="users-online"><span class="number">89</span></div>
        <div class="usertext-body"><div class="md"><h2>Rules</h2><ol><li>Be kind</li></ol></div></div>
        <div class="bottom"><span class="age"><time datetime="2008-01-25T06:32:16Z"></time></span></div>
    </div></div>
    <div id="siteTable">
        <div class="thing" data-subreddit="other" data-subreddit-fullname="t5_wrong"></div>
        <div class="thing" data-subreddit="javascript" data-subreddit-fullname="t5_2qh30"></div>
    </div>`;

test('GET ' + endpoint + ' Old Reddit sidebar requires exact subscriber counts, identity and creation date', () => {
    const result = sidebar('javascript', oldPage);
    assert.equal(result.subscribers, 12345);
    assert.equal(result.weekly_active_users, null);
    assert.equal(result.subreddit_id, 't5_2qh30');
    assert.equal(result.description, 'JavaScript news');
    assert.equal(result.created_at, '2008-01-25T06:32:16.000Z');
    assert.equal(result.rules, 'Be kind');
    assert.throws(() => sidebar('other', oldPage));
    for (const page of [oldPage.replace('12,345', '12K'), oldPage.replace('datetime', 'missing'),
        oldPage.replace('t5_2qh30', ''), '<title>Challenge</title>' + oldPage]) {
        assert.throws(() => sidebar('javascript', page));
    }
});

test('GET ' + endpoint + ' closes Playwright on success, incomplete rules, timeout and blocks', async () => {
    let closed = 0, status = 200;
    const target = 'https://www.reddit.com/r/javascript/';
    let html = oldPage;
    const page = {
        route() {},
        waitForFunction: async () => ({ jsonValue: () => html === modern ? 'modern' : 'classic' }),
        url: () => target,
        goto(url) {
            assert.equal(url, target);
            if (status === 504) throw Object.assign(Error(), { name: 'TimeoutError' });
            return { ok: () => status === 200, status: () => status, headers: () => ({ 'content-type': 'text/html' }) };
        },
        evaluate() { return html; }
    };
    const launcher = { async launch(options) {
        assert.equal(options.proxy.server, 'http://primary.example');
        return { async newPage() { return page; }, async close() { closed++; } };
    } };
    const render = () => readBrowserDetails('javascript', 'http://primary.example', launcher);
    assert.equal((await render()).rules, 'Be kind');
    html = modern;
    assert.equal((await render()).weekly_active_users, 250);
    html = oldPage.replace('<h2>Rules</h2>', '');
    await assert.rejects(render(), /Incomplete rules/);
    status = 403;
    await assert.rejects(render(), { statusCode: 403 });
    status = 504;
    await assert.rejects(render(), { name: 'TimeoutError' });
    assert.equal(closed, 5);
});

test('GET ' + endpoint + ' browser success uses one shared slot per miss', async () => {
    let slots = 0, debits = 0, paid = 0;
    const lookup = createLookup({ env: configured, notify: () => {},
        runBrowser: async task => { slots++; return task(); },
        browser: async (name, proxy) => {
            assert.equal(proxy, 'a');
            return sidebar(name, oldPage);
        },
        fallback: () => { paid++; return managed; }
    });
    const get = age => lookup('javascript', age, user, async () => { debits++; return 9; });
    for (let i = 0; i < 3; i++) await get();
    const [first, other] = await Promise.all([get('1d'), get('1d')]);
    assert.equal(first.subscribers, 12345);
    assert.equal(other.credits_charged, 0);
    assert.equal((await get('1d')).cached, true);
    assert.deepEqual([slots, debits, paid], [4, 4, 0]);
});

test('GET ' + endpoint + ' browser queue saturation stops all fallback without a debit', async () => {
    const calls = [];
    const lookup = createLookup({ env: configured, notify: a => calls.push(a.stage),
        runBrowser: async () => { throw new ProfileBusyError(); },
        browser: () => calls.push('browser'), fallback: () => calls.push('paid')
    });
    await assert.rejects(lookup('javascript', undefined, user, () => calls.push('debit')), ProfileBusyError);
    assert.deepEqual(calls, ['Queue']);
});

const modern = `<shreddit-subreddit-header subreddit-id="t5_2qh30" subreddit-name="JavaScript"
    subscribers="20" weekly-active-users="250" weekly-contributions="0" created-utc="1201242736"
    banner-url="banner" icon-url="icon" description="JS"></shreddit-subreddit-header>
    <shreddit-subreddit-rules><span slot="title">One</span><span slot="title">Two</span></shreddit-subreddit-rules>`;

test('GET ' + endpoint + ' validates identity, rules and counts on the community page', () => {
    const full = communityPage('javascript', modern);
    assert.deepEqual([full.subreddit_id, full.subscribers, full.weekly_active_users, full.weekly_contributions,
        full.header_img, full.icon_img, full.description, full.rules], ['t5_2qh30', 20, 250, 0, 'banner', 'icon', 'JS', 'One | Two']);
    assert.throws(() => communityPage('wrong', modern));
    assert.throws(() => communityPage('javascript', modern.split('<shreddit-subreddit-rules>')[0]));
    assert.throws(() => communityPage('javascript', modern.replace('subscribers="20"', 'subscribers="unknown"')));
    assert.throws(() => communityPage('javascript', '<title>Prove your humanity</title>' + modern));
});

test('GET ' + endpoint + ' fresh requests skip dated data and only use the legacy backup when Rayobyte is absent', async () => {
    const calls = [];
    const lookup = createService({
        env: { ...configured, RAYOBYTE_PROXY_URL: '' }, read: async () => null,
        browser: async (_, proxy) => { calls.push(proxy); blocked(); },
        directory: () => { calls.push('directory'); },
        fallback: async () => { calls.push('managed'); return managed; },
        notify: () => {}
    });
    const result = await lookup('javascript', undefined, user, async () => 9);
    assert.deepEqual(calls, ['a', 'c', 'managed']);
    assert.equal(result.credits_charged, 1);
});

test('GET ' + endpoint + ' Decodo then Rayobyte then ScrapeCreators, one debit and no vendor metadata', async t => {
    const calls = [], alerts = [], params = [];
    let debits = 0;
    t.mock.method(axios, 'get', async (url, options) => {
        calls.push(url);
        params.push(options.params);
        assert.equal(options.maxRedirects, 0);
        assert.equal(options.headers['x-api-key'], 'mock-key');
        return { data: managed };
    });
    const lookup = createLookup({ env: configured, notify: a => alerts.push(a), browser: async (_, proxy) => {
        calls.push(proxy);
        blocked();
    } });
    const get = age => lookup('JavaScript', age, user, async (_, price) => {
        debits++;
        assert.equal(price, 1);
        return 9;
    }, 'GET');
    const [result, duplicate] = await Promise.all([get(), get()]);
    assert.deepEqual(calls, ['a', 'b', 'https://api.scrapecreators.com' + endpoint]);
    assert.deepEqual(alerts.map(a => a.stage), ['Decodo', 'Rayobyte']);
    assert.equal(debits, 1);
    assert.equal(duplicate.credits_charged, 0);
    assert.deepEqual(result, { ...data, rules: 'Be kind', weekly_active_users: 100, weekly_contributions: 0,
        credits_charged: 1, credits_remaining: 9, cached: false, cached_at: null });
    await get('3d');
    assert.equal((await get('3d')).cached, true);
    assert.equal(debits, 2);
    assert.deepEqual(params, [{ subreddit: 'JavaScript' }, { subreddit: 'JavaScript', cache_max_age: '3d' }]);
});

test('GET ' + endpoint + ' free provider hits keep their timestamp and never seed a local entry', async () => {
    let calls = 0;
    const time = Date.parse('2026-01-01T00:00:00Z');
    const cached_at = new Date(time).toISOString();
    let now = time + 1000;
    const lookup = createLookup({ env: configured, now: () => now, browser: blocked, notify: () => {},
        fallback: async () => {
            calls++;
            return { ...managed, credits_charged: 0, cached_at };
        } });
    const get = () => lookup('javascript', '1d', user, () => assert.fail('Unexpected charge'));
    const result = await get();
    assert.equal(result.credits_remaining, 10);
    assert.equal(result.credits_charged, 0);
    assert.equal(result.cached_at, cached_at);
    assert.equal(result.cached, true);
    await get();
    assert.equal(calls, 2);
    now += 86400000;
    await assert.rejects(get(), { statusCode: 502 });
});

test('GET ' + endpoint + ' a fresh request never accepts a dated managed response', async () => {
    const lookup = createLookup({ env: configured, browser: blocked, notify: () => {},
        fallback: async () => ({ ...managed, cached_at: new Date(recorded).toISOString() }) });
    await assert.rejects(lookup('javascript', undefined, user, () => assert.fail('Unexpected charge')), { statusCode: 502 });
});

test('GET ' + endpoint + ' malformed managed results, cooldown, independent alerts and recovery', async () => {
    const alerts = [];
    const invalid = [{ ...managed, display_name: 'other' }, { ...managed, subscribers: null, weekly_active_users: null }, { ...managed, success: false }];
    let time = 0, calls = 0, debits = 0;
    const lookup = createLookup({ env: configured, browser: blocked, now: () => time, notify: a => alerts.push(a),
        fallback: async () => invalid[calls++] || managed });
    const get = () => lookup('javascript', '7d', user, async () => { debits++; return 9; }, 'GET');
    for (let i = 0; i < 4; i++) await assert.rejects(get(), { statusCode: 502 });
    assert.equal(calls, 3);
    assert.equal(debits, 0);
    assert.deepEqual(alerts.map(a => a.stage), ['Decodo', 'Rayobyte', 'ScrapeCreators', 'Endpoint']);
    assert.ok(!JSON.stringify(alerts).includes('secret'));
    time += 300001;
    assert.equal((await get()).credits_charged, 1);
    assert.equal(calls, 4);
});

test('GET ' + endpoint + ' no paid work after success, missing content, queue saturation or failed debit', async () => {
    let paid = 0;
    const lookupFor = read => createLookup({ env: configured, browser: read, notify: () => {}, fallback: () => { paid++; return managed; } });
    const get = (read, charge = async () => 9) => lookupFor(read)('javascript', undefined, user, charge);
    assert.equal((await get(async () => data)).credits_charged, 1);
    const missing = () => { throw Object.assign(Error(), { response: { status: 404 } }); };
    await assert.rejects(get(missing), { statusCode: 404 });
    await assert.rejects(get(() => { throw new ProfileBusyError(); }), ProfileBusyError);
    await assert.rejects(get(async () => data, async () => { throw Error('debit failed'); }), /debit failed/);
    assert.equal(paid, 0);
});

test('GET ' + endpoint + ' sends separate safe Discord warnings for recovery, provider credits, outage and overload', async t => {
    const original = process.env.DISCORD_WEBHOOK_URL;
    const fake = 'https://discord.invalid/mock';
    process.env.DISCORD_WEBHOOK_URL = fake;
    t.after(() => {
        if (original === undefined) delete process.env.DISCORD_WEBHOOK_URL;
        else process.env.DISCORD_WEBHOOK_URL = original;
    });
    const messages = [];
    t.mock.method(global, 'fetch', async (url, options) => {
        messages.push({ mock: url === fake, method: options.method, payload: JSON.parse(options.body) });
        return { ok: true };
    });
    let now = 1000, mode = 'recover', paid = 0, debits = 0;
    const lookup = createLookup({
        env: configured, now: () => now,
        run: async task => {
            if (mode === 'busy') throw new ProfileBusyError();
            return task();
        },
        browser: async (_, proxy) => mode === 'recover' && proxy === 'b' ? data : blocked(),
        fallback: async () => {
            paid++;
            throw Object.assign(Error('secret upstream credentials'), {
                response: { status: 402, data: { error: 'secret provider balance' } }
            });
        }
    });
    const get = () => lookup('javascript', undefined, user, async () => { debits++; return 9; }, 'GET');
    assert.equal((await get()).subreddit_id, data.subreddit_id);
    assert.equal(messages.length, 1);
    assert.equal(paid, 0);
    mode = 'outage';
    await assert.rejects(get(), { statusCode: 502 });
    await assert.rejects(get(), { statusCode: 502 });
    mode = 'busy';
    await assert.rejects(get(), ProfileBusyError);
    assert.equal(debits, 1);
    assert.equal(paid, 2);
    const stages = ['Decodo', 'Rayobyte', 'ScrapeCreators', 'Endpoint', 'Queue'];
    assert.equal(messages.length, stages.length);
    for (const [index, { mock, method, payload }] of messages.entries()) {
        assert.ok(mock);
        assert.equal(method, 'POST');
        assert.deepEqual(payload.allowed_mentions, { parse: [] });
        const embed = payload.embeds[0];
        assert.ok(embed.title.includes(stages[index]));
        assert.ok(embed.title.endsWith(endpoint));
        assert.match(embed.fields[2].value, /GET.*Reddit/s);
        assert.doesNotMatch(JSON.stringify(payload), /secret|https:|javascript|mock-key|credits_remaining/);
    }
    assert.equal(messages[2].payload.embeds[0].fields[0].value, '402');
    assert.match(messages[2].payload.embeds[0].fields[1].value, /available credits/);
    assert.equal(messages[3].payload.embeds[0].fields[0].value, '502');
    assert.equal(messages[4].payload.embeds[0].fields[0].value, '503');
    now += 60000;
    await assert.rejects(get(), ProfileBusyError);
    assert.equal(messages.length, stages.length + 1);
});

test('GET ' + endpoint + ' notification failure cannot break a successful recovery', async () => {
    const lookup = createLookup({ env, browser: async (_, proxy) => proxy === 'a' ? blocked() : data,
        notify: async () => { throw Error('Webhook unavailable'); } });
    const result = await lookup('javascript', undefined, user, async () => 9);
    assert.equal(result.subreddit_id, data.subreddit_id);
    assert.equal(result.credits_charged, 1);
});

test('GET ' + endpoint + ' proxy order, cooldown, sanitized alerts, free duplicates and cache isolation', async () => {
    const calls = [], alerts = [];
    let time = 1, debits = 0;
    const lookup = createLookup({ env, now: () => time, notify: a => alerts.push(a), browser: async (_, proxy) => {
        calls.push(proxy);
        if (proxy === 'a') throw Error('secret');
        return data;
    } });
    const get = (age, owner = user) => lookup('javascript', age, owner, async () => { debits++; return 9; }, 'GET');
    const results = await Promise.all([get('1d'), get('1d', { id: 2, credits: 4 })]);
    assert.equal(results[1].credits_remaining, 4);
    assert.equal(results[1].credits_charged, 0);
    assert.equal((await get('1d')).cached, true);
    await get();
    await get();
    await get();
    assert.equal(debits, 4);
    assert.deepEqual(calls, ['a','b','a','b','a','b','b']);
    assert.equal(alerts.length, 1);
    assert.ok(!JSON.stringify(alerts).includes('secret'));
    time += 86400001;
    await get('1d');
    assert.deepEqual(calls.slice(-2), ['a','b']);
});

test('GET ' + endpoint + ' public errors, balance, failed debit, cache and overload', async t => {
    let mode, reads = 0, credits = 10;
    const logs = [], alerts = [];
    const lookup = createLookup({ env: configured, notify: a => alerts.push(a),
        now: () => recorded + 27 * day, directory: () => ({ data: [record] }), run: async task => {
        if (mode === 'busy') throw new ProfileBusyError();
        return task();
    }, runBrowser: async task => {
        if (mode === 'browserBusy') throw new ProfileBusyError();
        return task();
    }, browser: async () => {
        reads++;
        if (['blocked', 'fallback'].includes(mode)) blocked();
        return data;
    }, fallback: async () => {
        if (mode === 'blocked') blocked();
        return managed;
    } });
    const app = express();
    app.use('/v1', publicApiErrors, universalCacheMiddleware);
    app.use((req, res, next) => { req.user = { ...user, credits }; next(); });
    app.get(endpoint, details({ lookup, logApiRequest: (...args) => logs.push(args[2]), chargeProfile: async () => {
        if (mode === 'debit') throw Object.assign(Error(), { statusCode: 403 });
        return 9;
    } }));
    const server = app.listen(0, '127.0.0.1');
    t.after(() => server.close());
    await require('node:events').once(server, 'listening');
    async function get(status, query = 'name=r/javascript&cache_max_age=1d') {
        const res = await fetch('http://127.0.0.1:' + server.address().port + endpoint + '?' + query);
        assert.equal(res.status, status);
        assert.equal(res.headers.get('cache-control'), 'private, no-store');
        if (status === 503) assert.equal(res.headers.get('retry-after'), '5');
        const body = await res.json();
        assert.ok(!JSON.stringify(body).includes('secret'));
        if (status !== 200) assert.equal(body.credits_charged, 0);
        return body;
    }
    await get(400, 'url=https://example.org/r/javascript');
    await get(400, 'subreddit=javascript&cache_max_age=2d');
    credits = 0;
    await get(403);
    credits = 10;
    mode = 'busy';
    await get(503);
    assert.equal(reads, 0);
    mode = 'available';
    const dated = await get(200, 'subreddit=javascript&cache_max_age=30d');
    assert.equal(dated.cached, true);
    assert.equal(dated.cached_at, new Date(recorded).toISOString());
    assert.equal(dated.credits_charged, 0);
    assert.equal(dated.credits_remaining, 10);
    assert.equal(reads, 0);
    mode = 'browserBusy';
    await get(503);
    assert.equal(reads, 0);
    mode = 'blocked';
    await get(502);
    assert.deepEqual(alerts.map(a => a.stage), ['Queue','Decodo','Rayobyte','ScrapeCreators','Endpoint']);
    mode = 'debit';
    await get(403);
    mode = 'fallback';
    const fresh = await get(200);
    assert.equal(fresh.credits_charged, 1);
    assert.equal(fresh.credits_remaining, 9);
    assert.equal(fresh.subreddit_id, 't5_2qh30');
    assert.equal(fresh.weekly_active_users, 100);
    assert.equal((await get(200, 'url=https://www.reddit.com/r/JavaScript/&cache_max_age=1d')).cached, true);
    assert.deepEqual(logs, [0,0,0,0,0,0,0,0,1,0]);
});

const primary = 'http://primary.example';
const secondary = 'http://backup.example';
test('GET ' + endpoint + ' reads ordinary public HTML before rendering, skips blocks and never spends on overload', async t => {
    const pages = [], agents = [], alerts = [];
    let renders = 0, debits = 0;
    t.mock.method(axios, 'get', async (url, options) => {
        assert.equal(url, 'https://www.reddit.com/r/javascript/');
        assert.equal(options.proxy, false);
        assert.equal(options.maxRedirects, 0);
        assert.ok(options.signal);
        agents.push(options.httpsAgent);
        return { data: pages.shift(), headers: { 'content-type': 'text/html' } };
    });
    const get = createService({ env: { PROXY_URL: primary, RAYOBYTE_PROXY_URL: secondary, SCRAPE_CREATORS_API_KEY: 'fixture' },
        fallback: assert.fail, notify: e => alerts.push(e), browser: async () => { renders++; return data; } });
    const fetch = () => get('javascript', undefined, user, async () => { debits++; return 9; });
    pages.push('<title>Reddit</title><form action="/challenge"></form>', oldPage);
    assert.equal((await fetch()).subscribers, 12345);
    assert.notEqual(agents[0], agents[1]);
    assert.equal(alerts[0].stage, 'Decodo');
    assert.equal(alerts[0].statusCode, 403);
    pages.push(modern);
    assert.equal((await fetch()).weekly_active_users, 250);
    assert.equal(renders, 0);
    pages.push('<shreddit-app></shreddit-app><script src="/app.js"></script>');
    assert.equal((await fetch()).subscribers, 20);
    assert.equal(renders, 1);
    pages.push('<div id="private-subreddit"></div>');
    await assert.rejects(fetch(), { statusCode: 404 });
    assert.equal(debits, 3);
    assert.equal(agents.length, 5);
});

test('GET ' + endpoint + ' preserves null subscribers with complete weekly metrics and rejects mixed identities', async () => {
    const weekly = communityPage('javascript', modern.replace('subscribers="20"', ''));
    assert.equal(weekly.subscribers, null);
    assert.equal(weekly.weekly_contributions, 0);
    assert.throws(() => communityPage('javascript', modern + '<shreddit-subreddit-sidebar subreddit-name="other"></shreddit-subreddit-sidebar>'));
    const get = createService({ env: { SCRAPE_CREATORS_API_KEY: 'fixture' }, notify: () => {},
        fallback: async () => ({ ...managed, subscribers: null }) });
    const result = await get('javascript', undefined, user, async () => 9);
    assert.equal(result.subscribers, null);
    assert.equal(result.weekly_active_users, 100);
    assert.equal(result.credits_charged, 1);
});

test('GET ' + endpoint + ' duplicate backup is skipped, blocked 200 pages never consume a browser slot', async t => {
    let requests = 0;
    t.mock.method(axios, 'get', async () => {
        requests++;
        return { headers: { 'content-type': 'text/html' }, data: '<title>Reddit</title><form><input name="challenge"></form>' };
    });
    const get = createService({ env: { PROXY_URL: primary, RAYOBYTE_PROXY_URL: primary, OXYLABS_PROXY_URL: secondary },
        notify: () => {}, runBrowser: assert.fail, fallback: assert.fail });
    await assert.rejects(get('javascript', undefined, user, assert.fail), { statusCode: 502 });
    assert.equal(requests, 1);
});

const { dailyProfile } = require('../scrapers/reddit-details-daily');
const modified = '2026-12-21T04:30:57+00:00';
const today = Date.parse('2026-12-21T12:00:00Z');
const canonical = 'https://submouse.com/r/javascript/';
const stats = [
    '<link rel="canonical" href="' + canonical + '">',
    '<script type="application/ld+json">' + JSON.stringify({
        '@type': 'WebPage', dateModified: modified, url: canonical, about: { name: 'r/javascript' }
    }) + '</script>',
    '<script type="application/ld+json">' + JSON.stringify({
        '@type': 'FAQPage', mainEntity: [
            { acceptedAnswer: { text: 'r/javascript has 2,459,922 subscribers (Dec 21, 2026), with more details.' } },
            { acceptedAnswer: { text: 'r/javascript was created on Jan 25, 2008, and is public.' } }
        ]
    }) + '</script>',
    '<h1>r/javascript</h1><h2>About r/javascript</h2><blockquote>Public description</blockquote>',
    '<h2>Rules of r/javascript</h2><p>The moderators list 2 rules.</p><ol><li>First</li><li>Second</li></ol>'
].join('');

test('GET ' + endpoint + ' checks both dates and both identities for opt-in statistics', () => {
    const profile = dailyProfile(record, stats, today, day);
    assert.equal(profile.time, Date.parse(modified));
    assert.equal(profile.data.subreddit_id, record.name);
    assert.equal(profile.data.subscribers, 2459922);
    assert.equal(profile.data.description, 'Public description');
    assert.equal(profile.data.rules, 'First | Second');
    assert.equal(profile.data.weekly_active_users, null);
    assert.equal(profile.data.weekly_contributions, null);
    assert.equal(profile.data.icon_img, null);
    assert.equal(dailyProfile(record, stats, today + day, day), undefined);
    for (const html of [stats.replace(canonical, 'https://example.org/'), stats.replace('Jan 25', 'Jan 24'),
        stats.replace('Dec 21', 'Dec 20'), stats.replace('2,459,922', '2.5M'), stats.replace('Public description', ''),
        stats.replace(modified, '2026-12-22T00:00:00Z'), stats.replace('<h1>r/javascript', '<h1>r/other')]) {
        assert.throws(() => dailyProfile(record, html, today, day));
    }
    const partial = stats.replace('list 2', 'list 3');
    assert.match(dailyProfile(record, partial, today, day).data.rules, /javascript\/wiki\/index/);
    for (const description of ['# Rules\nOld title', '[Rules](/r/other/wiki/index)']) {
        assert.throws(() => dailyProfile({ ...record, description }, partial, today, day));
    }
});

test('GET ' + endpoint + ' daily data never serves fresh requests or becomes a new cache entry', async t => {
    const requests = [];
    t.mock.method(axios, 'get', async (url, options) => {
        requests.push(url);
        assert.equal(url, canonical);
        assert.equal(options.maxRedirects, 0);
        assert.equal(options.proxy, false);
        assert.ok(options.signal);
        return { data: stats, headers: { 'content-type': 'text/html' }, status: 200 };
    });
    let direct = 0, directory = 0;
    const get = createService({
        env: { PROXY_URL: primary, SCRAPE_CREATORS_API_KEY: 'mock' }, now: () => today,
        read: async () => { direct++; return data; }, notify: () => {},
        directory: async () => { directory++; return { data: [record] }; },
        browser: assert.fail, fallback: assert.fail
    });
    const dated = () => get('javascript', '1d', user, assert.fail);
    const [one, duplicate, fresh] = await Promise.all([dated(), dated(), get('javascript', undefined, user, async () => 9)]);
    assert.equal(one.credits_charged, 0);
    assert.equal(one.cached_at, new Date(modified).toISOString());
    assert.equal(duplicate.cached_at, one.cached_at);
    assert.equal(fresh.credits_charged, 1);
    assert.equal(fresh.cached, false);
    assert.equal(fresh.subscribers, 20);
    assert.equal((await dated()).cached_at, one.cached_at);
    assert.deepEqual([direct, directory, requests.length], [1, 2, 2]);
});

test('GET ' + endpoint + ' backup independently validates daily data after a proxy failure', async () => {
    const calls = [], alerts = [];
    const get = createLookup({
        env: configured, now: () => today, notify: event => alerts.push(event),
        directory: async () => ({ data: [record] }),
        daily: async (_, proxy) => { calls.push(proxy); return proxy === 'a' ? '<html></html>' : stats; },
        read: blocked, browser: assert.fail, fallback: assert.fail
    });
    assert.equal((await get('javascript', '1d', user, assert.fail)).subscribers, 2459922);
    assert.deepEqual(calls, ['a','b']);
    assert.deepEqual(alerts.map(a => a.stage), ['Decodo Daily', 'Decodo']);
});
