const test = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const { IncomingMessage, ServerResponse } = require('node:http');
const { threadsHandler, targetFor } = require('../threads/routes');
const { createThreadsLookup, endpoints } = require('./threads');
const { ProfileBusyError } = require('./instagram-capacity');
const { universalCacheMiddleware } = require('../../cacheMiddleware');
const { publicApiErrors } = require('../utils/public-api-errors');


const user = { username: 'threads', pk: '900719925474099312', follower_count: 25 };
const post = { user, id: '1234567890987654321', code: 'AbcDef12345', taken_at: 1735689600, media_type: 1 };
const url = 'https://www.threads.com/@threads/post/' + post.code;
const env = { SCRAPE_CREATORS_API_KEY: 'fixture' };
const proxyEnv = { ...env, RAYOBYTE_PROXY_URL: 'ray', PROXY_URL: 'dec' };

function check(kind) {
    const price = kind === 'users' ? 2 : 1;
    const endpoint = endpoints[kind], name = 'GET ' + endpoint;
    const input = kind === 'post' ? { url } : ['profile', 'posts'].includes(kind) ? { handle: '@threads' } : { query: 'coffee' };
    const target = targetFor(kind, input);
    const payload = { profile: user, post: { post, comments: [] }, users: { users: [user] } }[kind] ?? { posts: [post] };
    const item = { ...payload, success: true, credits_remaining: 999, debug: 'secret' };
    const options = { env, notify: () => {}, read: assert.fail };
    const provider = 'ScrapeCreators';

    if (kind === 'search' || kind === 'users') test(name + ' completes verified empty searches on the first proxy', async () => {
        const { extract, records } = require('../scrapers/threads-public');
        const field = kind === 'users' ? 'xdt_api__v1__users__search_connection' : 'searchResults';
        const connection = kind === 'users' ? { edges: [], rank_token: 'token' } :
            { edges: [], page_info: { has_next_page: false, end_cursor: null } };
        const data = { [field]: connection };
        for (const partial of [{ edges: [] }, { ...connection, inform_module: {} },
            { ...connection, page_info: { has_next_page: true } }]) {
            assert.equal(extract(kind, [{ [field]: partial }], target), undefined);
        }
        if (kind === 'search') {
            const source = JSON.stringify({ __bbox: { result: { data, errors: [{}] } } });
            assert.deepEqual(records('<script type="application/json">' + source + '</script>', kind), []);
        }
        const calls = [], alerts = [];
        const lookup = createThreadsLookup(kind, { env: proxyEnv, notify: e => alerts.push(e), fetchPage: assert.fail,
            read: async (_, q, proxy) => { calls.push(proxy); return extract(kind, [data], q); } });
        const result = await lookup(target, n => assert.equal(n, price), price);
        assert.deepEqual(result.data, kind === 'users' ? { users: [] } : { posts: [] });
        assert.deepEqual(calls, ['ray']);
        assert.deepEqual(alerts, []);
    });

    test(name + ' enforces cache policy and uses backup on malformed primary results', async () => {
        let count = 0;
        const lookup = createThreadsLookup(kind, { env: proxyEnv, now: () => 1, notify: () => {},
            read: async (_, __, proxy) => { count++; return proxy === 'ray' ? {} : payload; }, fetchPage: assert.fail });
        if (kind === 'post' || kind === 'profile') {
            const opt = targetFor(kind, { ...input, cache_max_age: '1d' });
            await lookup(opt, n => assert.equal(n, price), price);
            const hit = await lookup(opt, assert.fail, price);
            assert.equal(hit.data.cached, true);
            assert.equal(hit.credits_charged, 0);
            assert.equal(count, 2);
        } else assert.throws(() => targetFor(kind, { ...input, cache_max_age: '1d' }));
        const before = count;
        await lookup(target, n => assert.equal(n, price), price);
        assert.equal(count, before + 2);
        const busy = createThreadsLookup(kind, { env: proxyEnv, notify: () => {}, fetchPage: assert.fail,
            runBrowser: async () => { throw new ProfileBusyError(); } });
        await assert.rejects(busy(target, assert.fail, price), ProfileBusyError);
    });

    test(name + ' shares identical work, charges once and never retries a failed debit', async () => {
        let calls = 0;
        const lookup = createThreadsLookup(kind, { ...options, fetchPage: async () => { calls++; return item; } });
        const run = () => lookup(target, n => assert.equal(n, price), price);
        assert.deepEqual((await Promise.all([run(), run()])).map(r => r.credits_charged), [price, 0]);
        await assert.rejects(lookup(target, () => { throw Error('debit'); }, price), /debit/);
        await run();
        assert.equal(calls, 3);
        const hit = createThreadsLookup(kind, { ...options, fetchPage: async () => ({ cached: true, ...item }) });
        assert.equal((await hit(target, assert.fail, price)).credits_charged, 0);
    });

    test(name + ' validates before billing, cools down each proxy and groups alerts', async () => {
        const alerts = [], calls = [];
        let now = 1;
        const lookup = createThreadsLookup(kind, { env: proxyEnv, now: () => now, notify: e => alerts.push(e),
            read: async (_, __, proxy) => { calls.push(proxy); return now === 1 ? {} : item; },
            fetchPage: async () => { calls.push('paid'); return item; } });
        for (let i = 0; i < 4; i++) await lookup(target, n => assert.equal(n, price), price);
        assert.deepEqual(calls, [...Array(3).fill(['ray','dec','paid']).flat(), 'paid']);
        assert.deepEqual(alerts.map(a => a.stage), ['Rayobyte','Decodo']);
        now += 300001;
        await lookup(target, () => {}, price);
        assert.equal(calls.at(-1), 'ray');
        const bad = createThreadsLookup(kind, { ...options, fetchPage: async () => [] });
        await assert.rejects(bad(target, assert.fail, price), { statusCode: 502 });
    });

    test(name + ' validates the Express response, balance, no caching, overload, sanitized errors and single log', async () => {
        const app = express(), logs = [], alerts = [], costs = [];
        let busy = false, calls = 0;
        app.use('/v1', publicApiErrors, universalCacheMiddleware);
        app.get(endpoint, (req, res, next) => { req.user = { credits: Number(req.headers.balance) }; next(); },
            threadsHandler(kind, { ...options, notify: e => alerts.push(e),
                chargeProfile: async (user, n) => { costs.push(n); return user.credits - n; },
                logApiRequest: async (_, path, cost, params, status) => logs.push({ path, cost, params, status }),
                runLookup: async task => { if (busy) throw new ProfileBusyError(); return task(); },
                fetchPage: async () => {
                    if (++calls === 1) return item;
                    if (calls === 2) throw Object.assign(Error('ScrapeCreators secret'), { response: { status: 403 } });
                    throw Object.assign(Error('secret'), { code: 'ETIMEDOUT' });
                } }));
        async function send(params, status, balance = price) {
            const req = new IncomingMessage(null);
            req.method = 'GET';
            req.url = endpoint + '?' + new URLSearchParams(params);
            req.headers.balance = String(balance);
            const res = new ServerResponse(req);
            const before = logs.length;
            const raw = await new Promise((resolve, reject) => { res.end = resolve; app.handle(req, res, reject); });
            const body = JSON.parse(raw);
            assert.equal(res.statusCode, status);
            assert.equal(res.getHeader('cache-control'), 'private, no-store');
            if (status === 503) assert.equal(res.getHeader('retry-after'), '5');
            assert.equal(body.success, status === 200);
            assert.equal(body.credits_charged, status === 200 ? price : 0);
            assert.doesNotMatch(JSON.stringify(body), /secret|fixture|socialcrawl|scrapecreators|rayobyte|decodo/i);
            assert.equal(logs.length, before + 1);
            assert.equal(logs.at(-1).cost, body.credits_charged);
            assert.equal(logs.at(-1).path, endpoint);
            return body;
        }
        await send({}, 400);
        assert.match((await send({ ...input, cache_max_age: 'bad' }, 400)).error, /cache_max_age/);
        await send(input, 403, 0);
        if (kind === 'users') assert.match((await send(input, 403, 1)).error, /requires 2 credits/);
        busy = true;
        await send(input, 503);
        assert.equal(calls, 0);
        busy = false;
        const result = await send(input, 200);
        assert.equal(result.credits_remaining, 0);
        assert.equal(result.username ?? result.users?.[0]?.username ?? result.post?.user.username ?? result.posts[0].user.username, user.username);
        await send(input, 502);
        await send(input, 504);
        assert.deepEqual(costs, [price]);
        assert.deepEqual(alerts.map(e => e.stage), ['Queue', provider, 'Endpoint']);
        assert.doesNotMatch(JSON.stringify([alerts, logs]), /fixture|secret|coffee|@threads/);
    });
}

module.exports = { check, post, user, url, env };
