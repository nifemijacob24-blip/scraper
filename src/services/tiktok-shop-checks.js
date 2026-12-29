const test = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const { IncomingMessage, ServerResponse } = require('node:http');
const { publicApiErrors } = require('../utils/public-api-errors');
const { universalCacheMiddleware } = require('../../cacheMiddleware');
const { ProfileBusyError } = require('./instagram-capacity');
const { shopHandler, shopTarget } = require('../tiktok/shop');
const { endpoints, createShopLookup } = require('./tiktok-shop');
const env = { SCRAPE_CREATORS_API_KEY: 'fixture', PROXY_URL: 'unused', RAYOBYTE_PROXY_URL: 'unused' };
const options = { env, notify: () => {} };
const charge = amount => assert.equal(amount, 1);
const id = '1731578642912612516';
const url = 'https://www.tiktok.com/shop/pdp/example/' + id;
const store = 'https://www.tiktok.com/shop/store/example/7495794203056835079';
const listing = { product_id: id, title: 'Example', product_price_info: { sale_price_format: '5.00' } };

function checks(name, query, sample, invalid) {
    const endpoint = endpoints[name];
    const target = shopTarget(name, query);
    test('GET ' + endpoint + ' validation, balance, billing, overload and safe HTTP errors', async () => {
        let jobs = 0;
        const logs = [], costs = [], alerts = [];
        const lookup = createShopLookup(name, { env, notify: e => alerts.push(e), runLookup: async task => {
            if (++jobs === 2) throw new ProfileBusyError();
            return task();
        }, fetchPage: async () => {
            if (jobs === 3) throw Object.assign(Error('ScrapeCreators secret'), { code: 'ERR_CANCELED' });
            return { ...sample, credits_remaining: 900, credits_charged: 7, debug: 'secret' };
        } });
        const app = express();
        app.use('/v1', publicApiErrors, universalCacheMiddleware);
        app.get(endpoint, (req, res, next) => { req.user = { credits: Number(req.get('balance')) }; next(); },
            shopHandler(name, { lookup, chargeProfile: async (user, cost) => { costs.push(cost); return user.credits - cost; },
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
        const bad = [{}, { ...query, cache_max_age: '1d' }, { ...query, region: 'invalid' }, ...invalid];
        for (const q of bad) await send(q, 400);
        await send(query, 403, 0);
        await send(query, 200);
        await send(query, 503);
        await send(query, 504);
        assert.deepEqual(costs, [1]);
        assert.equal(logs.length, bad.length + 4);
        assert.deepEqual(alerts.map(a => a.stage), ['Queue', 'ScrapeCreators', 'Endpoint']);
        assert.ok(alerts.every(a => a.endpoint === endpoint && a.params.platform === 'TikTok'));
        assert.doesNotMatch(JSON.stringify([logs, alerts]), /secret|fixture|example/);
    });


    test('GET ' + endpoint + ' sends only supported parameters directly and never caches locally', async t => {
        const calls = [];
        t.mock.method(require('axios'), 'get', async (address, config) => {
            assert.equal(address, 'https://api.scrapecreators.com' + endpoint);
            assert.ok(config.signal);
            assert.equal(config.maxRedirects, 0);
            calls.push(config.params);
            return { data: { ...sample, cached: calls.length === 3 } };
        });
        const lookup = createShopLookup(name, options);
        const { id, ...params } = target;
        await assert.rejects(lookup(target, () => { throw Error('debit'); }, 1), /debit/);
        const pair = await Promise.all([lookup(target, charge, 1), lookup(target, assert.fail, 1)]);
        assert.deepEqual(pair.map(r => r.credits_charged), [1, 0]);
        await lookup(target, assert.fail, 1);
        await lookup(target, charge, 1);
        assert.deepEqual(calls, Array(4).fill(params));
    });

    test('GET ' + endpoint + ' partial results trigger cooldown and grouped alerts without billing', async () => {
        let now = 1, calls = 0;
        const alerts = [];
        const lookup = createShopLookup(name, { env, now: () => now, notify: a => alerts.push(a.stage),
            fetchPage: async () => ++calls <= 3 ? { success: true } : sample });
        for (let i = 0; i < 4; i++) await assert.rejects(lookup(target, assert.fail, 1), { statusCode: 502 });
        assert.equal(calls, 3);
        assert.deepEqual(alerts, ['ScrapeCreators', 'Endpoint']);
        now += 300001;
        await lookup(target, charge, 1);
    });
}
module.exports = { checks, url, store, id, listing, options, charge };
