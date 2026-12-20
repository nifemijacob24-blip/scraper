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
const createLookup = options => createService({ directory: async () => ({ data: [] }), ...options });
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
        now: () => now, read: async () => { live++; return data; }, browser: blocked, notify: () => {},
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
        }, read: blocked, browser: blocked, notify: () => {}, fallback: () => assert.fail('Unexpected fallback') });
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
    const target = 'https://old.reddit.com/r/javascript/';
    let html = oldPage;
    const page = {
        route() {},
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
    html = oldPage.replace('<h2>Rules</h2>', '');
    await assert.rejects(render(), /Incomplete rules/);
    status = 403;
    await assert.rejects(render(), { statusCode: 403 });
    status = 504;
    await assert.rejects(render(), { name: 'TimeoutError' });
    assert.equal(closed, 4);
});

test('GET ' + endpoint + ' browser success survives HTML cooldown and uses one shared slot per miss', async () => {
    let reads = 0, slots = 0, debits = 0, paid = 0;
    const lookup = createLookup({ env: configured, notify: () => {},
        read: () => { reads++; blocked(); },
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
    assert.deepEqual([reads, slots, debits, paid], [3, 4, 4, 0]);
});

test('GET ' + endpoint + ' browser queue saturation stops all fallback without a debit', async () => {
    const calls = [];
    const lookup = createLookup({ env: configured, notify: a => calls.push(a.stage),
        read: (_, proxy) => { calls.push(proxy); blocked(); },
        runBrowser: async () => { throw new ProfileBusyError(); },
        browser: () => calls.push('browser'), fallback: () => calls.push('paid')
    });
    await assert.rejects(lookup('javascript', undefined, user, () => calls.push('debit')), ProfileBusyError);
    assert.deepEqual(calls, ['a', 'Decodo', 'Queue']);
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
    assert.throws(() => communityPage('javascript', modern.replace('subscribers="20"', '')));
    assert.throws(() => communityPage('javascript', '<title>Prove your humanity</title>' + modern));
});

test('GET ' + endpoint + ' skips the directory for fresh requests and reads public HTML without .json calls', async t => {
    const urls = [];
    t.mock.method(axios, 'get', async (url, options) => {
        urls.push(url);
        assert.equal(options.maxRedirects, 0);
        return { status: 200, headers: { 'content-type': 'text/html' },
            data: urls.length === 1 ? '<html>Challenge</html>' : modern };
    });
    let paid = 0;
    const lookup = createService({
        env: { ...configured, PROXY_URL: 'http://primary.example', RAYOBYTE_PROXY_URL: 'http://backup.example' },
        browser: blocked, notify: () => {}, fallback: () => { paid++; return managed; }
    });
    const result = await lookup('javascript', undefined, user, async () => 9);
    const base = 'https://www.reddit.com/r/javascript/';
    assert.deepEqual(urls, [base, base]);
    assert.equal(result.rules, 'One | Two');
    assert.equal(paid, 0);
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
        calls.push(proxy + ' browser');
        blocked();
    }, read: async (_, proxy) => {
        calls.push(proxy);
        blocked();
    } });
    const get = age => lookup('JavaScript', age, user, async (_, price) => {
        debits++;
        assert.equal(price, 1);
        return 9;
    }, 'GET');
    const [result, duplicate] = await Promise.all([get(), get()]);
    assert.deepEqual(calls, ['a', 'a browser', 'b', 'b browser', 'https://api.scrapecreators.com' + endpoint]);
    assert.deepEqual(alerts.map(a => a.stage), ['Decodo', 'Decodo Browser', 'Rayobyte', 'Rayobyte Browser']);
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
    const lookup = createLookup({ env: configured, now: () => now, read: blocked, browser: blocked, notify: () => {},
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
    const lookup = createLookup({ env: configured, read: blocked, browser: blocked, notify: () => {},
        fallback: async () => ({ ...managed, cached_at: new Date(recorded).toISOString() }) });
    await assert.rejects(lookup('javascript', undefined, user, () => assert.fail('Unexpected charge')), { statusCode: 502 });
});

test('GET ' + endpoint + ' malformed managed results, cooldown, independent alerts and recovery', async () => {
    const alerts = [];
    const invalid = [{ ...managed, display_name: 'other' }, { ...managed, subscribers: null }, { ...managed, success: false }];
    let time = 0, calls = 0, debits = 0;
    const lookup = createLookup({ env: configured, read: blocked, browser: blocked, now: () => time, notify: a => alerts.push(a),
        fallback: async () => invalid[calls++] || managed });
    const get = () => lookup('javascript', '7d', user, async () => { debits++; return 9; }, 'GET');
    for (let i = 0; i < 4; i++) await assert.rejects(get(), { statusCode: 502 });
    assert.equal(calls, 3);
    assert.equal(debits, 0);
    assert.deepEqual(alerts.map(a => a.stage), ['Decodo', 'Decodo Browser', 'Rayobyte', 'Rayobyte Browser', 'ScrapeCreators', 'Endpoint']);
    assert.ok(!JSON.stringify(alerts).includes('secret'));
    time += 300001;
    assert.equal((await get()).credits_charged, 1);
    assert.equal(calls, 4);
});

test('GET ' + endpoint + ' no paid work after success, missing content, queue saturation or failed debit', async () => {
    let paid = 0;
    const lookupFor = read => createLookup({ env: configured, read, browser: blocked, notify: () => {}, fallback: () => { paid++; return managed; } });
    const get = (read, charge = async () => 9) => lookupFor(read)('javascript', undefined, user, charge);
    assert.equal((await get(async () => data)).credits_charged, 1);
    const missing = () => { throw Object.assign(Error(), { response: { status: 404 } }); };
    await assert.rejects(get(missing), { statusCode: 404 });
    await assert.rejects(get(() => { throw new ProfileBusyError(); }), ProfileBusyError);
    await assert.rejects(get(async () => data, async () => { throw Error('debit failed'); }), /debit failed/);
    assert.equal(paid, 0);
});

test('GET ' + endpoint + ' proxy order, cooldown, sanitized alerts, free duplicates and cache isolation', async () => {
    const calls = [], alerts = [];
    let time = 1, debits = 0;
    const lookup = createLookup({ env, browser: blocked, now: () => time, notify: a => alerts.push(a), read: async (_, proxy) => {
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
    assert.equal(alerts.length, 2);
    assert.ok(!JSON.stringify(alerts).includes('secret'));
    time += 86400001;
    await get('1d');
    assert.deepEqual(calls.slice(-2), ['a','b']);
});

test('GET ' + endpoint + ' public errors, balance, failed debit, cache and overload', async t => {
    let mode, reads = 0, credits = 10;
    const logs = [], alerts = [];
    const lookup = createLookup({ env: configured, browser: blocked, notify: a => alerts.push(a),
        now: () => recorded + 27 * day, directory: () => ({ data: [record] }), run: async task => {
        if (mode === 'busy') throw new ProfileBusyError();
        return task();
    }, runBrowser: async task => {
        if (mode === 'browserBusy') throw new ProfileBusyError();
        return task();
    }, read: async () => {
        reads++;
        if (['blocked', 'fallback', 'browserBusy'].includes(mode)) blocked();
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
    assert.equal(reads, 1);
    mode = 'blocked';
    await get(502);
    assert.deepEqual(alerts.map(a => a.stage), ['Queue','Decodo','Decodo Browser','Rayobyte','Rayobyte Browser','ScrapeCreators','Endpoint']);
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
