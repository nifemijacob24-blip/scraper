const test = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const { IncomingMessage, ServerResponse } = require('node:http');
const { amazonHandler, targetFor } = require('../amazon/routes');
const { createAmazonLookup } = require('./amazon-orchestrator');
const { ProfileBusyError } = require('./instagram-capacity');
const { universalCacheMiddleware } = require('../../cacheMiddleware');
const { publicApiErrors } = require('../utils/public-api-errors');


const asin = '0735211299', url = 'https://www.amazon.com/shop/example';
const env = { GETANYAPI_KEY: 'fixture', SCRAPE_CREATORS_API_KEY: 'fixture' };
const proxyEnv = { ...env, RAYOBYTE_PROXY_URL: 'ray', PROXY_URL: 'dec' };

function check(kind) {
    const endpoint = '/v1/amazon/' + kind, name = 'GET ' + endpoint;
    const input = { product: { asin }, search: { keyword: 'notebooks' }, storefront: { url } }[kind];
    const target = targetFor(kind, input);
    const row = { asin, title: 'Example', price: 12, debug: 'secret' };
    const item = kind === 'product' ? row : [row];
    const options = { env, notify: () => {}, read: assert.fail };
    const provider = kind === 'storefront' ? 'ScrapeCreators' : 'GetAnyAPI';

    test(name + ' shares identical work, charges once and never retries a failed debit', async () => {
        let calls = 0;
        const lookup = createAmazonLookup(kind, { ...options, fetchPage: async () => { calls++; return item; } });
        const run = () => lookup(target, n => assert.equal(n, 1), 1);
        assert.deepEqual((await Promise.all([run(), run()])).map(r => r.credits_charged), [1, 0]);
        await assert.rejects(lookup(target, () => { throw Error('debit'); }, 1), /debit/);
        await run();
        assert.equal(calls, 3);
        const hit = createAmazonLookup(kind, { ...options, fetchPage: async () => ({ cached: true, data: item }) });
        assert.equal((await hit(target, assert.fail, 1)).credits_charged, 0);
    });

    test(name + ' validates before billing, cools down each proxy and groups alerts', async () => {
        const alerts = [], calls = [];
        let now = 1;
        const lookup = createAmazonLookup(kind, { env: proxyEnv, now: () => now, notify: e => alerts.push(e),
            read: async (_, proxy) => { calls.push(proxy); return now === 1 ? {} : item; },
            fetchPage: async () => { calls.push('paid'); return item; } });
        for (let i = 0; i < 4; i++) await lookup(target, n => assert.equal(n, 1), 1);
        assert.deepEqual(calls, [...Array(3).fill(['ray','dec','paid']).flat(), 'paid']);
        assert.deepEqual(alerts.map(a => a.stage), ['Rayobyte','Decodo']);
        now += 300001;
        await lookup(target, () => {}, 1);
        assert.equal(calls.at(-1), 'ray');
        const bad = createAmazonLookup(kind, { ...options, fetchPage: async () => [] });
        await assert.rejects(bad(target, assert.fail, 1), { statusCode: 502 });
    });

    test(name + ' validates the Express response, balance, no caching, overload, sanitized errors and single log', async () => {
        const app = express(), logs = [], alerts = [], costs = [];
        let busy = false, calls = 0;
        app.use('/v1', publicApiErrors, universalCacheMiddleware);
        app.get(endpoint, (req, res, next) => { req.user = { credits: Number(req.headers.balance) }; next(); },
            amazonHandler(kind, { ...options, notify: e => alerts.push(e),
                chargeProfile: async (user, n) => { costs.push(n); return user.credits - n; },
                logApiRequest: async (_, path, cost, params, status) => logs.push({ path, cost, params, status }),
                runLookup: async task => { if (busy) throw new ProfileBusyError(); return task(); },
                fetchPage: async () => {
                    if (++calls === 1) return item;
                    if (calls === 2) throw Object.assign(Error('GetAnyAPI secret'), { response: { status: 403 } });
                    throw Object.assign(Error('secret'), { code: 'ETIMEDOUT' });
                } }));
        async function send(params, status, balance = 1) {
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
            assert.equal(body.credits_charged, status === 200 ? 1 : 0);
            assert.doesNotMatch(JSON.stringify(body), /secret|fixture|getanyapi|scrapecreators|rayobyte|decodo/i);
            assert.equal(logs.length, before + 1);
            assert.equal(logs.at(-1).cost, body.credits_charged);
            assert.equal(logs.at(-1).path, endpoint);
            return body;
        }
        await send({}, 400);
        assert.match((await send({ ...input, cache_max_age: '1d' }, 400)).error, /cache_max_age/);
        await send(input, 403, 0);
        busy = true;
        await send(input, 503);
        assert.equal(calls, 0);
        busy = false;
        const result = await send(input, 200);
        assert.equal(result.credits_remaining, 0);
        assert.equal((result.data || result.products[0]).asin, asin);
        await send(input, 502);
        await send(input, 504);
        assert.deepEqual(costs, [1]);
        assert.deepEqual(alerts.map(e => e.stage), ['Queue', provider, 'Endpoint']);
        assert.doesNotMatch(JSON.stringify([alerts, logs]), /fixture|secret|notebooks|example/);
    });
}

module.exports = { check, asin, url };
