const test = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const { IncomingMessage, ServerResponse } = require('node:http');
const { profile, profileTarget } = require('../linkedin/profile');
const { createProfile, endpoint } = require('./linkedin-profile');
const axios = require('axios');
const { publicApiErrors } = require('../utils/public-api-errors');
const { universalCacheMiddleware } = require('../../cacheMiddleware');
const { ProfileBusyError } = require('./instagram-capacity');

const { parseProfile } = require('../scrapers/linkedin-profile');
const env = { SCRAPE_CREATORS_API_KEY: 'fixture' };
const proxies = { ...env, RAYOBYTE_PROXY_URL: 'primary', PROXY_URL: 'backup' };
const target = profileTarget({ handle: ' @Example ' });
const sample = { success: true, name: 'Test Person', location: 'Lagos', followers: 0,
    url: target.url, credits_charged: 7, credits_remaining: 9999, debug: 'secret' };
const charge = cost => assert.equal(cost, 1);
const options = { env, notify: () => {} };

test('GET /v1/linkedin/profile validates public identity and maps visible fields without paid calls', async t => {
    const person = { '@type': 'Person', url: target.url, name: sample.name, address: { addressLocality: 'Lagos' },
        worksFor: [{ name: 'Company' }], alumniOf: [{ '@type': 'EducationalOrganization', name: 'School' }],
        interactionStatistic: { interactionType: 'https://schema.org/FollowAction', userInteractionCount: 0 } };
    const html = '<link rel="canonical" href="' + target.url + '"><h1>Test Person</h1>' +
        '<script type="application/ld+json">' + JSON.stringify({ '@graph': [person] }) + '</script>';
    assert.throws(() => parseProfile('<h1>Sign in</h1>', target));
    assert.throws(() => parseProfile(html.replace('Test Person', 'Someone Else'), target));
    assert.throws(() => parseProfile(html, profileTarget({ handle: 'another' })));
    assert.deepEqual(profileTarget({ url: target.url + '/?tracking=secret' }), target);
    t.mock.method(axios, 'get', async (url, config) => {
        assert.equal(url, target.url);
        assert.equal(config.maxRedirects, 0);
        assert.equal(config.proxy, false);
        return { data: html, headers: { 'content-type': 'text/html' } };
    });
    const lookup = createProfile({ ...options, env: { PROXY_URL: 'http://proxy.test' }, fetchPage: assert.fail });
    const { data } = await lookup(target, charge, 1);
    assert.equal(data.followers, 0);
    assert.equal(data.experience[0].company, 'Company');
    assert.equal(data.education[0].school, 'School');
});

test('incomplete primary falls through to backup, then managed only when necessary', async () => {
    const calls = [], alerts = [];
    const lookup = createProfile({ env: proxies, notify: e => alerts.push(e), read: async (_, proxy) => {
        calls.push(proxy);
        return calls.length === 2 ? sample : { ...sample, followers: null };
    }, fetchPage: async q => { assert.equal(q.url, target.url); calls.push('managed'); return sample; } });
    await lookup(target, charge, 1);
    await lookup(target, charge, 1);
    assert.deepEqual(calls, ['primary', 'backup', 'primary', 'backup', 'managed']);
    assert.deepEqual(alerts.map(a => a.stage), ['Rayobyte', 'Decodo']);
    assert.ok(alerts.every(a => a.params.platform === 'LinkedIn'));
    for (const patch of [{ followers: null }, { url: 'https://www.linkedin.com/in/other' }, { name: ' ' }]) {
        const bad = createProfile({ ...options, fetchPage: async () => ({ ...sample, ...patch }) });
        await assert.rejects(bad(target, assert.fail, 1), { statusCode: 502 });
    }
});

test('fresh by default, shared duplicates, failed debit and free provider hits', async () => {
    let calls = 0;
    const lookup = createProfile({ ...options, fetchPage: async () => ({ ...sample, cached: ++calls === 4 }) });
    await assert.rejects(lookup(target, () => { throw Error('debit'); }, 1), /debit/);
    const pair = await Promise.all([lookup(target, charge, 1), lookup(target, assert.fail, 1)]);
    assert.deepEqual(pair.map(r => r.credits_charged), [1, 0]);
    await lookup(target, charge, 1);
    assert.equal((await lookup(target, assert.fail, 1)).credits_charged, 0);
    assert.equal(calls, 4);
});

test('three upstream failures pause calls and alerts are grouped and sanitized', async () => {
    const alerts = [];
    let now = 1000, calls = 0;
    const lookup = createProfile({ env, now: () => now, notify: e => alerts.push(e), fetchPage: async () => {
        if (++calls <= 3) throw Object.assign(Error('secret'), { response: { status: 403 } });
        return sample;
    } });
    for (let n = 0; n < 4; n++) await assert.rejects(lookup(target, assert.fail, 1), { statusCode: 502 });
    assert.equal(calls, 3);
    assert.deepEqual(alerts.map(e => e.stage), ['ScrapeCreators', 'Endpoint']);
    assert.doesNotMatch(JSON.stringify(alerts), /example|secret|fixture/);
    now += 300001;
    await lookup(target, charge, 1);
});

test('GET /v1/linkedin/profile HTTP validation, low balance, overload, timeout and logging', async () => {
    const app = express(), costs = [], alerts = [], logs = [];
    let jobs = 0;
    const lookup = createProfile({ ...options, notify: a => alerts.push(a), runLookup: async task => {
        if (++jobs === 2) throw new ProfileBusyError();
        return task();
    }, fetchPage: async q => {
        if (q.url.endsWith('/timeout')) throw Object.assign(Error('ScrapeCreators secret'), { code: 'ERR_CANCELED' });
        return sample;
    } });
    app.use('/v1', publicApiErrors, universalCacheMiddleware);
    app.get(endpoint, (req, res, next) => { req.user = { credits: Number(req.get('balance')) }; next(); },
        profile({ lookup, chargeProfile: async (user, cost) => { costs.push(cost); return user.credits - cost; },
            logApiRequest: async (_, ...args) => logs.push(args) }));
    // Exercise the Express stack without requiring a local TCP listener.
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
        return data;
    }
    for (const bad of [{}, { handle: '@' }, { url: 'https://www.linkedin.com.evil.org/in/test' }, { handle: 'abc', cache_max_age: '1d' }]) {
        await send(bad, 400);
    }
    await send(target, 403, 0);
    assert.equal((await send(target, 200)).followers, 0);
    await send(target, 503);
    await send({ handle: 'timeout' }, 504);
    assert.deepEqual(costs, [1]);
    assert.equal(logs.length, 8);
    assert.deepEqual(alerts.map(a => a.stage), ['Queue', 'ScrapeCreators', 'Endpoint']);
    assert.doesNotMatch(JSON.stringify([alerts, logs]), /secret|fixture|example/);
});
