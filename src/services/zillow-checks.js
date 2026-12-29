const test = require('node:test');
const assert = require('node:assert/strict');
const { IncomingMessage, ServerResponse } = require('node:http');
const express = require('express');
const axios = require('axios');
const { publicApiErrors } = require('../utils/public-api-errors');
const { universalCacheMiddleware } = require('../../cacheMiddleware');
const { ProfileBusyError } = require('./instagram-capacity');
const { targetFor, zillowHandler } = require('../zillow/routes');
const { endpoints, createZillowLookup } = require('./zillow');

const env = { GETANYAPI_KEY: 'fixture', PROXY_URL: 'unused', RAYOBYTE_PROXY_URL: 'unused' };
const zpid = '12345678901234567890';
const url = 'https://www.zillow.com/homedetails/Example-St-Austin-TX/' + zpid + '_zpid/';
const property = { zpid, url, addressLine: 'Example St', streetAddress: 'Example St', city: 'Austin',
    state: 'TX', zipcode: '78701', price: 125000, beds: 0, baths: null, credits_remaining: 9999, debug: 'secret' };
const payload = { output: { found: true, data: { items: [property] } } };

function check(kind) {
    const endpoint = endpoints[kind], name = 'GET ' + endpoint;
    const item = kind === 'item';
    const query = item ? { url: url + '?tracking=secret' } : { location: ' Austin, TX ' };
    const target = targetFor(kind, query);

    test(name + ' calls the configured operation only, with bounded transport and sanitized output', async t => {
        const calls = [];
        t.mock.method(axios, 'post', async (endpoint, input, config) => {
            calls.push({ endpoint, input });
            assert.equal(config.proxy, false);
            assert.equal(config.maxRedirects, 0);
            assert.equal(config.httpsAgent.options.rejectUnauthorized, true);
            assert.equal(config.headers.Authorization, 'Bearer fixture');
            assert.ok(config.signal instanceof AbortSignal);
            return { data: payload };
        });
        const lookup = createZillowLookup(kind, { env, notify: () => {} });
        const result = await lookup(target, cost => assert.equal(cost, 1), 1);
        assert.deepEqual(calls, [{ endpoint: 'https://api.getanyapi.com/v1/run/zillow.' + (item ? 'property' : 'search'),
            input: item ? { url } : { location: 'Austin, TX', limit: 25 } }]);
        const row = item ? result.data : result.data.listings[0];
        assert.equal(row.zpid, zpid);
        assert.equal(row.beds, 0);
        assert.equal(row.baths, null);
        assert.equal(row.debug, undefined);
        assert.equal(row.credits_remaining, undefined);
    });

    test(name + ' checks balance, shares concurrent work only and keeps replays and failed debits free', async () => {
        const costs = [];
        let calls = 0;
        const lookup = createZillowLookup(kind, { env, notify: () => {}, fetchPage: async () => {
            calls++;
            return { ...payload, replayed: calls === 2 };
        } });
        const run = () => lookup(target, n => costs.push(n), 1);
        await assert.rejects(lookup(target, assert.fail, 0), { statusCode: 403 });
        assert.equal(calls, 0);
        const results = await Promise.all([run(), run()]);
        assert.deepEqual(results.map(r => r.credits_charged), [1, 0]);
        assert.equal((await run()).credits_charged, 0);
        await assert.rejects(lookup(target, () => { throw Error('debit'); }, 1), /debit/);
        await run();
        assert.deepEqual(costs, [1, 1]);
        assert.equal(calls, 4);
        const missing = createZillowLookup(kind, { env: {}, notify: () => {}, fetchPage: assert.fail });
        await assert.rejects(missing(target, assert.fail, 1), { statusCode: 502 });
    });

    test(name + ' pauses after three invalid results, groups alerts and reopens after five minutes', async () => {
        const alerts = [];
        let calls = 0, time = 10;
        const lookup = createZillowLookup(kind, { env, now: () => time, notify: e => alerts.push(e),
            fetchPage: async () => ++calls <= 3 ? { output: { found: true, data: { items: [] } } } : payload });
        for (let i = 0; i < 4; i++) await assert.rejects(lookup(target, assert.fail, 1), { statusCode: 502 });
        assert.equal(calls, 3);
        assert.deepEqual(alerts.map(e => e.stage), ['GetAnyAPI', 'Endpoint']);
        assert.doesNotMatch(JSON.stringify(alerts), /Austin|secret|fixture|unused/);
        time += 300001;
        await lookup(target, n => assert.equal(n, 1), 1);
    });

    test(name + ' HTTP validation, no cache, overload, not found, sanitized timeout and billing', async () => {
        const app = express(), logs = [], alerts = [], debits = [];
        let mode = 'ok', calls = 0;
        app.use('/v1', publicApiErrors, universalCacheMiddleware);
        app.get(endpoint, (req, res, next) => { req.user = { credits: Number(req.headers.balance) }; next(); },
            zillowHandler(kind, { env, notify: e => alerts.push(e),
                chargeProfile: async (user, n) => { debits.push(n); return user.credits - n; },
                logApiRequest: async (_, path, n, params, status) => logs.push({ path, n, params, status }),
                runLookup: async task => { if (mode === 'busy') throw new ProfileBusyError(); return task(); },
                fetchPage: async () => {
                    calls++;
                    if (mode === 'absent') return { output: { found: false, reason: 'not_found' } };
                    if (mode === 'timeout') throw Object.assign(Error('GetAnyAPI secret'), { code: 'ETIMEDOUT' });
                    if (mode === 'bad') throw Object.assign(Error('secret'), { response: { status: 401 } });
                    return payload;
                }
            }));
        async function send(params, status, balance = 2) {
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
            assert.doesNotMatch(JSON.stringify(body), /secret|9999|fixture|getanyapi/i);
            assert.equal(logs.length, before + 1);
            assert.equal(logs.at(-1).n, body.credits_charged);
            assert.equal(logs.at(-1).path, endpoint);
            return body;
        }
        await send({}, 400);
        assert.match((await send({ ...query, cache_max_age: '1d' }, 400)).error, /cache_max_age/);
        const bad = item ? { ...query, zpid: '9' } : { ...query, page: '2' };
        assert.match((await send(bad, 400)).error, item ? /zpid/ : /page/);
        await send(query, 403, 0);
        mode = 'busy';
        await send(query, 503);
        assert.equal(calls, 0);
        mode = 'ok';
        const body = await send(query, 200);
        assert.equal(body.credits_remaining, 1);
        if (item) assert.equal(body.zpid, zpid);
        else {
            assert.deepEqual(body.query, { location: 'Austin, TX', page: 1 });
            assert.equal(body.total_results_on_page, 1);
        }
        mode = 'absent';
        await send(query, 404);
        mode = 'timeout';
        await send(query, 504);
        mode = 'bad';
        await send(query, 502);
        assert.deepEqual(debits, [1]);
        assert.deepEqual(alerts.map(e => e.stage), ['Queue', 'GetAnyAPI', 'Endpoint']);
        assert.doesNotMatch(JSON.stringify([alerts, logs]), /Austin|secret|fixture/);
    });
}

module.exports = { check, property, zpid, url };
