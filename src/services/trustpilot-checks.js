const test = require('node:test');
const assert = require('node:assert/strict');
const { IncomingMessage, ServerResponse } = require('node:http');
const express = require('express');
const { publicApiErrors } = require('../utils/public-api-errors');
const { universalCacheMiddleware } = require('../../cacheMiddleware');
const { endpoints, createTrustpilotLookup } = require('./trustpilot-orchestrator');
const { trustpilotHandler } = require('../trustpilot/routes');
const { ProfileBusyError } = require('./instagram-capacity');

const review = { url: 'https://www.trustpilot.com/reviews/abc123', title: 'Helpful', text: 'Very good',
    rating: 5, createdUtc: 1700000000, verified: false, debug: 'secret' };
const author = { id: 'example.org', username: 'example.org', display_name: 'Example', posts_count: 12,
    url: 'https://www.trustpilot.com/review/example.org', external_url: 'https://example.org/', debug: 'secret' };
const searchResponse = { success: true, data: { items: [{ author }] }, credits_remaining: 9999 };
const reviewResponse = { output: { found: true, data: { items: [review] } } };

function check(kind) {
    const reviews = kind === 'reviews';
    const env = reviews ? { ANYAPI_KEY: 'test' } : { SOCIALCRAWL_API_KEY: 'test' };
    const endpoint = endpoints[kind], name = 'GET ' + endpoint;
    const target = reviews ? { domain: 'example.org', limit: 20, sort: 'recency', stars: '' } : { query: 'Example' };
    const response = reviews ? reviewResponse : searchResponse;
    const stage = reviews ? 'GetAnyAPI' : 'SocialCrawl';

    test(name + ' exercises validation, billing, safe HTTP errors, overload and one log per request', async () => {
        const app = express(), alerts = [], logs = [], debits = [];
        let mode = 'success', calls = 0;
        app.use('/v1', publicApiErrors, universalCacheMiddleware);
        app.get(endpoint, (req, res, next) => { req.user = { credits: Number(req.headers.balance) }; next(); },
            trustpilotHandler(kind, { env, notify: e => alerts.push(e),
                runLookup: async task => { if (mode === 'busy') throw new ProfileBusyError(); return task(); },
                chargeProfile: async (user, n) => { debits.push(n); return user.credits - n; },
                logApiRequest: async (_, path, cost, params, status) => logs.push({ path, cost, params, status }),
                fetchPage: async () => {
                    calls++;
                    if (mode === 'bad') throw Object.assign(Error('GetAnyAPI SocialCrawl secret'), { response: { status: 401 } });
                    if (mode === 'timeout') throw Object.assign(Error('secret'), { code: 'ERR_CANCELED' });
                    if (mode === 'absent') return { output: { found: false, reason: 'not_found' } };
                    return response;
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
            assert.doesNotMatch(JSON.stringify(body), /9999|secret|socialcrawl|getanyapi|scrapecreators/i);
            assert.equal(body.success, status === 200);
            assert.equal(body.credits_charged, status === 200 ? 1 : 0);
            assert.equal(logs.length, before + 1);
            assert.equal(logs.at(-1).path, endpoint);
            assert.equal(logs.at(-1).cost, body.credits_charged);
            if (status === 503) assert.equal(res.getHeader('retry-after'), '5');
            return body;
        }
        await send({}, 400);
        assert.match((await send({ ...target, cache_max_age: '1d' }, 400)).error, /cache_max_age/);
        await send(target, 403, 0);
        mode = 'busy';
        await send(target, 503);
        assert.equal(calls, 0);
        mode = 'success';
        const result = await send(target, 200);
        assert.equal(result.credits_remaining, 1);
        if (reviews) {
            assert.equal(result.data.items[0].rating, 5);
            assert.deepEqual(result.query, target);
            mode = 'absent';
            await send(target, 404);
        } else {
            assert.equal(result.total_results, 1);
            assert.equal(result.businesses[0].author.username, 'example.org');
        }
        mode = 'bad';
        await send(target, 502);
        mode = 'timeout';
        await send(target, 504);
        assert.deepEqual(debits, [1]);
        assert.deepEqual(alerts.map(e => e.stage), ['Queue', stage, 'Endpoint']);
        assert.doesNotMatch(JSON.stringify([logs, alerts]), /secret|unused/);
    });

    test(name + ' shares only concurrent work, checks balance and never charges for provider hits or failures', async () => {
        const costs = [];
        let calls = 0;
        const lookup = createTrustpilotLookup(kind, { env, notify: () => {}, fetchPage: async () => {
            calls++;
            return calls === 2 ? { ...response, cached: true } : response;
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
        const missing = createTrustpilotLookup(kind, { env: {}, notify: () => {}, fetchPage: assert.fail });
        await assert.rejects(missing(target, assert.fail, 1), { statusCode: 502 });
    });

    test(name + ' invalid results pause the provider for five minutes and alerts recover', async () => {
        const alerts = [];
        let time = 1, calls = 0;
        const lookup = createTrustpilotLookup(kind, { env, now: () => time, notify: e => alerts.push(e),
            fetchPage: async () => ++calls <= 3 ? { success: true, data: {}, debug: 'secret' } : response });
        for (let i = 0; i < 4; i++) await assert.rejects(lookup(target, assert.fail, 1), { statusCode: 502 });
        assert.equal(calls, 3);
        assert.deepEqual(alerts.map(e => e.stage), [stage, 'Endpoint']);
        assert.doesNotMatch(JSON.stringify(alerts), /secret|example/i);
        time += 300001;
        await lookup(target, n => assert.equal(n, 1), 1);
    });
}

module.exports = { check, review, author, reviewResponse, searchResponse };
