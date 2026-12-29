// Shared offline contract checks for Twitter routes.
const test = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const { IncomingMessage, ServerResponse } = require('node:http');
const { publicApiErrors } = require('../utils/public-api-errors');
const { universalCacheMiddleware } = require('../../cacheMiddleware');
const { ProfileBusyError } = require('./instagram-capacity');
const { twitterHandler, twitterTarget } = require('../twitter/routes');
const { routes, createTwitterLookup } = require('./twitter');

const env = { SCRAPE_CREATORS_API_KEY: 'fixture' };
const proxies = { ...env, RAYOBYTE_PROXY_URL: 'primary', PROXY_URL: 'backup' };
const url = 'https://x.com/example/status/1916982720317821050';
const communityUrl = 'https://x.com/i/communities/1926186499399139650';
const user = { screen_name: 'Example', name: 'Example Person', id_str: '11348282',
    followers_count: 32, friends_count: 12, protected: false, profile_image_url_https: 'photo' };
const tweet = { id_str: '1916982720317821050', full_text: 'Text', created_at: 'Sun Dec 27 13:12:00 +0000 2026',
    favorite_count: 0, retweet_count: 2, user };
const sampleTweet = { rest_id: tweet.id_str, legacy: { ...tweet, user: undefined }, views: { count: '123' } };
const options = { env, notify: () => {} };
const charge = cost => assert.equal(cost, 1);

function checks(name, query, sample, invalid = []) {
    const { endpoint, timeline, cache, trim, providerPath } = routes[name];
    const target = twitterTarget(name, query);
    const managed = !timeline;
    test('GET ' + endpoint + ' validation, balance, billing, overload and safe HTTP errors', async () => {
        let jobs = 0;
        const logs = [], costs = [], alerts = [];
        const lookup = createTwitterLookup(name, { env, notify: e => alerts.push(e), runLookup: async task => {
            if (++jobs === 2) throw new ProfileBusyError();
            return task();
        }, fetchPage: async () => {
            if (jobs === 3) throw Object.assign(Error('ScrapeCreators secret'), { code: 'ERR_CANCELED' });
            return { ...sample, credits_remaining: 900, credits_charged: 7, debug: 'secret' };
        } });
        const app = express();
        app.use('/v1', publicApiErrors, universalCacheMiddleware);
        app.get(endpoint, (req, res, next) => { req.user = { credits: Number(req.get('balance')) }; next(); },
            twitterHandler(name, { lookup, chargeProfile: async (user, cost) => { costs.push(cost); return user.credits - cost; },
                logApiRequest: async (_, ...args) => logs.push(args) }));
        async function send(params, status, balance = 1) {
            const req = new IncomingMessage(null);
            req.method = 'GET';
            req.url = endpoint + '?' + new URLSearchParams(params);
            req.headers.balance = String(balance);
            const res = new ServerResponse(req);
            const body = await new Promise((resolve, reject) => {
                res.end = resolve;
                app.handle(req, res, reject);
            });
            assert.equal(res.statusCode, status);
            assert.equal(res.getHeader('cache-control'), 'private, no-store');
            if (status === 503) assert.equal(res.getHeader('retry-after'), '5');
            const data = JSON.parse(body);
            assert.doesNotMatch(JSON.stringify(data), /secret|scrapecreators/i);
            assert.equal(data.credits_charged, status === 200 ? 1 : 0);
            assert.equal(data.success, status === 200);
            if (status === 200) assert.equal(data.credits_remaining, balance - 1);
            else assert.ok(data.error);
        }
        const bad = [{}, { url: 'https://www.x.com.evil.org/example' },
            { ...query, cache_max_age: cache ? '2d' : '1d' }, { ...query, cursor: 'next' }, { ...query, trim: trim ? 'maybe' : 'true' }, ...invalid];
        for (const q of bad) await send(q, 400);
        await send(query, 403, 0);
        await send(query, 200);
        await send(query, 503);
        await send(query, 504);
        assert.deepEqual(costs, [1]);
        assert.equal(logs.length, bad.length + 4);
        assert.deepEqual(alerts.map(a => a.stage), ['Queue', 'ScrapeCreators', 'Endpoint']);
        assert.ok(alerts.every(a => a.endpoint === endpoint && a.params.platform === 'Twitter'));
        assert.doesNotMatch(JSON.stringify([logs, alerts]), /secret|fixture|example/);
    });

    test('GET ' + endpoint + ' provider order, independent cooldowns and recovery', async () => {
        let now = 1;
        const calls = [], alerts = [];
        const lookup = createTwitterLookup(name, { env: proxies, now: () => now, notify: e => alerts.push(e.stage),
            read: async (_, proxy) => { calls.push(proxy); return {}; },
            fetchPage: async () => { calls.push('managed'); return sample; } });
        for (let i = 0; i < 4; i++) await lookup(target, charge, 1);
        const attempt = managed ? ['managed'] : ['primary', 'backup', 'managed'];
        assert.deepEqual(calls, [...attempt, ...attempt, ...attempt, 'managed']);
        assert.deepEqual(alerts, managed ? [] : ['Rayobyte', 'Decodo']);
        now += 300001;
        await lookup(target, charge, 1);
        assert.deepEqual(calls.slice(-attempt.length), attempt);
        if (!managed) {
            const backup = createTwitterLookup(name, { ...options, env: proxies, read: async (_, proxy) =>
                proxy === 'backup' ? [tweet] : {}, fetchPage: assert.fail });
            await backup(target, charge, 1);
        }
        let attempts = 0;
        const failing = createTwitterLookup(name, { ...options, fetchPage: async () => { attempts++; return { success: true }; } });
        for (let i = 0; i < 4; i++) await assert.rejects(failing(target, assert.fail, 1), { statusCode: 502 });
        assert.equal(attempts, 3);
    });

    test('GET ' + endpoint + ' fresh default, shared duplicates, failed debit and free provider hits', async () => {
        let calls = 0;
        const lookup = createTwitterLookup(name, { ...options, fetchPage: async () => ({ ...sample, cached: ++calls === 4 }) });
        await assert.rejects(lookup(target, () => { throw Error('debit'); }, 1), /debit/);
        const pair = await Promise.all([lookup(target, charge, 1), lookup(target, assert.fail, 1)]);
        assert.deepEqual(pair.map(r => r.credits_charged), [1, 0]);
        await lookup(target, charge, 1);
        assert.equal((await lookup(target, assert.fail, 1)).credits_charged, 0);
        assert.equal(calls, 4);
    });

    test('GET ' + endpoint + ' sends only supported options and keeps cache opt-in', async t => {
        const calls = [];
        t.mock.method(require('axios'), 'get', async (address, config) => {
            assert.equal(address, 'https://api.scrapecreators.com' + (providerPath || endpoint));
            assert.equal(config.maxRedirects, 0);
            assert.ok(config.signal);
            calls.push(config.params);
            return { data: sample };
        });
        const lookup = createTwitterLookup(name, options);
        const expected = routes[name].handle ? { handle: target.handle } : { url: target.url };
        await lookup(target, charge, 1);
        await lookup(target, charge, 1);
        assert.deepEqual(calls, [expected, expected]);
        if (trim) {
            await lookup({ ...target, trim: false }, charge, 1);
            assert.deepEqual(calls.at(-1), { ...expected, trim: false });
        }
        if (!cache) return;
        const q = { ...target, cache_max_age: '1d' };
        await lookup(q, charge, 1);
        assert.deepEqual(calls.at(-1), { ...expected, cache_max_age: '1d' });
        const hit = await lookup(q, assert.fail, 1);
        assert.equal(hit.data.cached, true);
        assert.equal(hit.credits_charged, 0);
        await lookup(target, charge, 1);
        if (trim) await lookup({ ...q, trim: true }, charge, 1);
        let attempts = 0;
        const cached = createTwitterLookup(name, { ...options, fetchPage: async () => ({ ...sample, cached: ++attempts === 1 }) });
        await cached(q, assert.fail, 1);
        await cached(q, charge, 1);
        assert.equal(attempts, 2);
    });
}

module.exports = { checks, url, communityUrl, user, tweet, sampleTweet, charge, options, proxies };
