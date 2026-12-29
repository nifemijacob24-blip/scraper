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

const endpoint = '/v1/linkedin/company/employees';
const operation = 'company_employees';
const item = { url: 'https://www.linkedin.com/in/demo', handle: 'demo', premium: false,
    companyUrl: 'https://www.linkedin.com/company/stripe/', companyId: '7540794820794105857', debug: 'secret' };
const sample = () => ({ costUsd: 90, resultId: 'secret', output: { found: true, data: { items: [item] } } });
const create = opts => createEngagement(operation, endpoint, { env, notify: () => {}, ...opts });
const target = targetFor(operation, { company: ' stripe ' });

test('GET ' + endpoint + ' direct request, ten-credit conditional debit, errors and safe logging', async t => {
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
    await send({ company: 'https://evil.test/company/stripe' }, 400);
    for (const extra of [{ limit: '0' }, { limit: '11' }, { jobTitle: ' ' }, { cache_max_age: '1d' }, { page: '2' }]) {
        await send({ company: 'stripe', ...extra }, 400);
    }
    assert.match((await send({ company: 'stripe' }, 403, 0, 9)).error, /10 credits/);
    status = 503;
    await send({ company: 'stripe' }, 503);
    assert.equal(calls.length, 0);
    status = 200;
    const data = await send({ company: 'stripe' }, 200, 10);
    assert.equal(data.credits_remaining, 193);
    assert.equal(data.items[0].companyId, item.companyId);
    assert.equal(data.items[0].premium, false);
    assert.deepEqual(calls[0], { company: 'stripe', limit: 10 });
    replayed = true;
    await send({ company: item.companyUrl, jobTitle: 'CEO OR CTO', limit: '3' }, 200);
    assert.deepEqual(calls[1], { company: item.companyUrl.slice(0, -1), limit: 3, jobTitle: 'CEO OR CTO' });
    status = 401;
    await send({ company: 'stripe' }, 502);
    assert.deepEqual(debits, [193]);
    assert.deepEqual(thresholds, [193]);
    assert.equal(logs.length, 12);
    assert.ok(logs.every(l => l[0] === endpoint));
    assert.deepEqual(alerts.map(a => a.stage), ['Queue', 'GetAnyAPI', 'Endpoint']);
    assert.doesNotMatch(JSON.stringify([alerts, logs]), /secret|fixture|stripe|CTO/);
});

test('fresh results cost ten once, shared requests and failed debits do not add charges', async () => {
    let calls = 0;
    const lookup = create({ fetchPage: async () => { calls++; return sample(); } });
    const charge = cost => assert.equal(cost, 10);
    await assert.rejects(lookup(target, () => { throw Error('debit'); }, 10), /debit/);
    const pair = await Promise.all([lookup(target, charge, 10), lookup(target, assert.fail, 10)]);
    assert.deepEqual(pair.map(r => r.credits_charged), [10, 0]);
    await lookup(target, charge, 10);
    assert.equal(calls, 3);
});

test('unavailable, malformed and mismatched profiles are free', async () => {
    const q = targetFor(operation, { company: item.companyUrl });
    for (const items of [[], [{}], [item, item], [{ ...item, handle: 'other' }],
        [{ ...item, companyUrl: 'https://www.linkedin.com/company/another' }]]) {
        const lookup = create({ fetchPage: async () => ({ output: { found: true, data: { items } } }) });
        await assert.rejects(lookup(q, assert.fail, 10), { statusCode: 502 });
    }
    const missing = create({ fetchPage: async () => ({ output: { found: false, data: null } }) });
    await assert.rejects(missing(q, assert.fail, 10), { statusCode: 404 });
});

test('GET ' + endpoint + ' provider timeout, grouped alerts and cooldown recovery', async () => {
    let calls = 0, time = 0;
    const alerts = [];
    const lookup = create({ now: () => time, notify: e => alerts.push(e), fetchPage: async () => {
        if (++calls <= 3) throw Object.assign(Error('private'), { code: 'ETIMEDOUT' });
        return sample();
    } });
    for (const statusCode of [504, 504, 504, 502]) await assert.rejects(lookup(target, assert.fail, 10), { statusCode });
    assert.equal(calls, 3);
    assert.deepEqual(alerts.map(a => a.stage), ['GetAnyAPI', 'Endpoint']);
    time += 300001;
    await lookup(target, cost => assert.equal(cost, 10), 10);
});
