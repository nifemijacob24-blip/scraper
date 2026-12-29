// Shared offline contract checks, invoked from each operation's test script.
const test = require('node:test');
const assert = require('node:assert/strict');
const axios = require('axios');
const express = require('express');
const { IncomingMessage, ServerResponse } = require('node:http');
const { publicApiErrors } = require('../utils/public-api-errors');
const { universalCacheMiddleware } = require('../../cacheMiddleware');
const { createProfileDebit } = require('./instagram-profile-credits');
const { ProfileBusyError } = require('./instagram-capacity');
const { engagementRoutes, targetFor } = require('../linkedin/engagement');
const { createEngagement } = require('./linkedin-engagement');

const env = { GETANYAPI_KEY: 'fixture', PROXY_URL: 'unused', RAYOBYTE_PROXY_URL: 'unused',
    SCRAPE_CREATORS_API_KEY: 'unused' };

function checkEndpoint(operation, url) {
    const endpoint = '/v1/linkedin/' + operation.replace('_', '/');
    const paged = operation === 'comment_reactions';
    const target = targetFor(operation, { url });
    const actor = { name: 'Demo', debug: 'secret' };
    const item = operation.endsWith('_reactions') ? { actor, reactionType: 'LIKE' } :
        { actor, commentary: 'Public text', engagement: { likes: 0 } };
    const sample = (id = '7510749329649725442') => ({ provider: 'secret', costUsd: 20, resultId: 'secret',
        output: { found: true, data: { items: [{ ...item, id, debug: 'secret' }],
            ...(paged && { page: 1, totalPages: 2, totalResults: 101 }) } } });
    const create = opts => createEngagement(operation, endpoint, { env, notify: () => {}, ...opts });

    test('GET ' + endpoint + ' direct request, five-credit conditional debit, errors and safe logging', async t => {
        const app = express(), alerts = [], logs = [], calls = [], debits = [], thresholds = [];
        let status = 200, replayed = false;
        t.mock.method(axios, 'get', assert.fail);
        t.mock.method(axios, 'post', async (path, body, config) => {
            calls.push(body);
            assert.equal(path, 'https://api.getanyapi.com/v1/run/linkedin.' + operation);
            assert.equal(config.headers.Authorization, 'Bearer fixture');
            assert.equal(config.proxy, false);
            assert.equal(config.maxRedirects, 0);
            assert.ok(config.signal);
            if (status !== 200) throw Object.assign(Error('GetAnyAPI secret'), { response: { status } });
            return { data: { ...sample(), replayed } };
        });
        const db = { from() { return this; }, update(row) { debits.push(row.credits); return this; },
            eq(field, value) { if (field === 'credits') assert.equal(value, 203); return this; },
            async select() { return { data: [{ credits: debits.at(-1) }] }; } };
        app.use('/v1', publicApiErrors, (req, res, next) => {
            req.user = { id: 'user', credits: Number(req.get('balance')) };
            next();
        }, universalCacheMiddleware);
        app.use('/v1/linkedin', engagementRoutes({ chargeProfile: createProfileDebit(db),
            sequenzy: { trackCreditDepletion: (_, balance) => thresholds.push(balance) },
            logApiRequest: async (_, ...args) => logs.push(args),
            serviceOptions: { env, notify: a => alerts.push(a), runLookup: async job => {
                if (status === 503) throw new ProfileBusyError();
                return job();
            } } }));
        async function send(params, expected, cost = 0, balance = 203) {
            const req = new IncomingMessage(null);
            req.method = 'GET';
            req.url = endpoint + '?' + new URLSearchParams(params);
            req.headers.balance = String(balance);
            const res = new ServerResponse(req);
            const body = await new Promise((resolve, reject) => {
                res.end = resolve;
                app.handle(req, res, reject);
            });
            const data = JSON.parse(body);
            assert.equal(res.statusCode, expected);
            assert.equal(data.credits_charged, cost);
            assert.equal(res.getHeader('cache-control'), 'private, no-store');
            if (expected === 503) assert.equal(res.getHeader('retry-after'), '5');
            assert.doesNotMatch(JSON.stringify(data), /secret|fixture|getanyapi|costUsd/i);
            return data;
        }
        await send({}, 400);
        await send({ url: url.replace('linkedin.com', 'linkedin.com.invalid') }, 400);
        await send({ url, cache_max_age: '1d' }, 400);
        await send({ url, page: '0' }, 400);
        await send({ url, limit: '101' }, 400);
        assert.match((await send({ url }, 403, 0, 4)).error, /5 credits/);
        status = 503;
        await send({ url }, 503);
        assert.equal(calls.length, 0);
        status = 200;
        const data = await send({ url }, 200, 5);
        assert.equal(data.credits_remaining, 198);
        assert.equal(data.items[0].id, '7510749329649725442');
        assert.equal(calls[0].url, url);
        assert.deepEqual(calls[0], target);
        if (paged) assert.equal(data.totalPages, 2);
        replayed = true;
        await send({ url }, 200);
        status = 401;
        await send({ url }, 502);
        assert.deepEqual(debits, [198]);
        assert.deepEqual(thresholds, [198]);
        assert.equal(logs.length, 10);
        assert.ok(logs.every(l => l[0] === endpoint));
        assert.deepEqual(alerts.map(a => a.stage), ['Queue', 'GetAnyAPI', 'Endpoint']);
        assert.doesNotMatch(JSON.stringify([alerts, logs]), /secret|fixture|commentUrn|activity-/);
    });

    test('GET ' + endpoint + ' fresh only, duplicate sharing, validation and unavailable content', async () => {
        let calls = 0;
        const lookup = create({ fetchPage: async () => { calls++; return sample(); } });
        const charge = cost => assert.equal(cost, 5);
        await assert.rejects(lookup(target, assert.fail, 4), { statusCode: 403 });
        await assert.rejects(lookup(target, () => { throw Error('debit'); }, 5), /debit/);
        const pair = await Promise.all([lookup(target, charge, 5), lookup(target, assert.fail, 5)]);
        assert.deepEqual(pair.map(r => r.credits_charged), [5, 0]);
        await lookup(target, charge, 5);
        assert.equal(calls, 3);
        for (const output of [null, { found: true, data: { items: [{}] } },
            { found: true, data: { items: [{ ...item, id: '1', postId: 'activity:123' }] } }]) {
            await assert.rejects(create({ fetchPage: async () => ({ output }) })(target, assert.fail, 5), { statusCode: 502 });
        }
        await assert.rejects(create({ fetchPage: async () => ({ output: { found: false, data: null } }) })
            (target, assert.fail, 5), { statusCode: 404 });
    });

    test('GET ' + endpoint + ' provider timeout, grouped alerts and cooldown recovery', async () => {
        let calls = 0, time = 0;
        const alerts = [];
        const lookup = create({ now: () => time, notify: e => alerts.push(e), fetchPage: async () => {
            if (++calls <= 3) throw Object.assign(Error('private'), { code: 'ETIMEDOUT' });
            return sample();
        } });
        for (const statusCode of [504, 504, 504, 502]) await assert.rejects(lookup(target, assert.fail, 5), { statusCode });
        assert.equal(calls, 3);
        assert.deepEqual(alerts.map(a => a.stage), ['GetAnyAPI', 'Endpoint']);
        time += 300001;
        await lookup(target, cost => assert.equal(cost, 5), 5);
    });

    test('GET ' + endpoint + ' options and page boundaries', async () => {
        const parse = params => targetFor(operation, { url, ...params });
        if (operation.startsWith('post_')) {
            assert.equal(target.limit, 100);
            assert.equal(parse({ limit: '7' }).limit, 7);
            if (operation === 'post_comments') {
                assert.equal(parse({ postedLimit: 'week' }).postedLimit, 'week');
                assert.throws(() => parse({ postedLimit: 'day' }));
            }
            return;
        }
        assert.throws(() => parse({ url: url.split('?')[0] }));
        const reply = url + '&replyUrn=another';
        if (!paged) {
            assert.deepEqual(parse({ url: reply }), target);
            assert.throws(() => parse({ page: '2' }));
            return;
        }
        assert.throws(() => parse({ url: reply }));
        const lookup = create({ fetchPage: async ({ page }) => {
            const raw = sample(String(page));
            raw.output.data.page = page;
            return raw;
        } });
        const pages = await Promise.all([target, parse({ page: '2' })].map(q => lookup(q, n => assert.equal(n, 5), 5)));
        assert.deepEqual(pages.map(p => p.data.items[0].id), ['1', '2']);
        await assert.rejects(create({ fetchPage: async () => sample() })(parse({ page: '2' }), assert.fail, 5),
            { statusCode: 502 });
    });
}

module.exports = { checkEndpoint };
