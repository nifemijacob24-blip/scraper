const test = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const { IncomingMessage, ServerResponse } = require('node:http');
const { mapsHandler, targetFor } = require('../gmaps/routes');
const { createMapsLookup, endpoints } = require('./gmaps');
const { ProfileBusyError } = require('./instagram-capacity');
const { universalCacheMiddleware } = require('../../cacheMiddleware');
const { publicApiErrors } = require('../utils/public-api-errors');

const listing = { title: 'Example', address: 'One St', location: { lat: 0, lng: 0 }, debug: 'secret' };
const review = { reviewId: 'id1', publishedAtDate: '2026-12-01', stars: 5, name: 'Example', text: 'Helpful', debug: 'secret' };
const env = { APIFY_API_TOKEN: 'fixture', PROXY_URL: 'unused' };

function check(kind) {
    const search = kind === 'search', endpoint = endpoints[kind], name = 'GET ' + endpoint;
    const input = search ? { query: 'coffee', location: 'Austin, TX' } : { url: 'https://www.google.com/maps/place/Example' };
    const target = targetFor(kind, input);
    const item = search ? listing : review;
    const max = search ? 50 : 10;
    const options = { env, notify: () => {}, read: assert.fail };

    test(name + ' caps volumes before external work and charges one credit for a full batch', async () => {
        assert.equal(target.limit, max);
        for (const limit of ['0', String(max + 1), '1x', '1.5', '-1', ['1']]) {
            assert.throws(() => targetFor(kind, { ...input, limit }));
        }
        const rows = Array.from({ length: max }, (_, i) => search ?
            { ...listing, title: 'Place ' + i } : { ...review, reviewId: 'id' + i });
        const lookup = createMapsLookup(kind, { ...options, fetchPage: async () => rows });
        const charges = [];
        const result = await lookup(target, n => charges.push(n), 1);
        assert.deepEqual(charges, [1]);
        assert.equal(result.credits_charged, 1);
        assert.equal(result.data.listings?.length ?? result.data.reviews?.length, max);
    });

    test(name + ' concurrent duplicates share work, different limits stay separate and debit failure is terminal', async () => {
        let calls = 0;
        const lookup = createMapsLookup(kind, { ...options, fetchPage: async () => { calls++; return [item]; } });
        const run = (limit = max) => lookup({ ...target, limit }, n => assert.equal(n, 1), 1);
        const results = await Promise.all([run(), run(), run(1)]);
        assert.deepEqual(results.map(r => r.credits_charged), [1, 0, 1]);
        assert.equal(calls, 2);
        await assert.rejects(lookup(target, () => { throw Error('debit'); }, 1), /debit/);
        await run();
        assert.equal(calls, 4);
        const missing = createMapsLookup(kind, { env: {}, notify: () => {}, fetchPage: assert.fail });
        await assert.rejects(missing(target, assert.fail, 1), { statusCode: 502 });
    });

    test(name + ' rejects ambiguous results, cools down and groups sanitized alerts', async () => {
        let now = 1, calls = 0;
        const alerts = [], invalid = [[], [item, item], [{ error: 'secret' }]];
        const lookup = createMapsLookup(kind, { ...options, now: () => now,
            notify: e => alerts.push(e), fetchPage: async () => invalid[calls++] ?? [item] });
        for (let i = 0; i < 4; i++) await assert.rejects(lookup(target, assert.fail, 1), { statusCode: 502 });
        assert.equal(calls, 3);
        assert.deepEqual(alerts.map(e => e.stage), ['Apify', 'Endpoint']);
        assert.doesNotMatch(JSON.stringify(alerts), /fixture|secret|Example|Austin/);
        now += 300001;
        await lookup(target, n => assert.equal(n, 1), 1);
    });

    test(name + ' validates the Express response, balance, no caching, overload, sanitized errors and single log', async () => {
        const app = express(), logs = [], alerts = [], costs = [];
        let busy = false, calls = 0;
        app.use('/v1', publicApiErrors, universalCacheMiddleware);
        app.get(endpoint, (req, res, next) => { req.user = { credits: Number(req.headers.balance) }; next(); },
            mapsHandler(kind, { ...options, notify: e => alerts.push(e),
                chargeProfile: async (user, n) => { costs.push(n); return user.credits - n; },
                logApiRequest: async (_, path, cost, params, status) => logs.push({ path, cost, params, status }),
                runLookup: async task => { if (busy) throw new ProfileBusyError(); return task(); },
                fetchPage: async () => {
                    if (++calls === 1) return [item];
                    if (calls === 2) throw Object.assign(Error('Apify secret'), { response: { status: 403 } });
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
            assert.doesNotMatch(JSON.stringify(body), /secret|fixture|apify|rayobyte|decodo/i);
            assert.equal(logs.length, before + 1);
            assert.equal(logs.at(-1).cost, body.credits_charged);
            assert.equal(logs.at(-1).path, endpoint);
            return body;
        }
        await send({}, 400);
        assert.match((await send({ ...input, limit: max + 1 }, 400)).error, /limit/);
        assert.match((await send({ ...input, cache_max_age: '1d' }, 400)).error, /cache_max_age/);
        await send(input, 403, 0);
        busy = true;
        await send(input, 503);
        assert.equal(calls, 0);
        busy = false;
        const result = await send(input, 200);
        assert.equal(result.credits_remaining, 0);
        assert.equal(result.total_results ?? result.total_reviews_extracted, 1);
        await send(input, 502);
        await send(input, 504);
        assert.deepEqual(costs, [1]);
        assert.deepEqual(alerts.map(e => e.stage), ['Queue', 'Apify', 'Endpoint']);
        assert.doesNotMatch(JSON.stringify([alerts, logs]), /fixture|secret|Austin|Example/);
    });
}

module.exports = { check, review, listing, env };
