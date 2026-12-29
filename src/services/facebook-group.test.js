const test = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const { IncomingMessage, ServerResponse } = require('node:http');
const { group, groupTarget } = require('../facebook/group');
const { createGroup, endpoint } = require('./facebook-group');
const axios = require('axios');
const { publicApiErrors } = require('../utils/public-api-errors');
const { universalCacheMiddleware } = require('../../cacheMiddleware');
const { ProfileBusyError } = require('./instagram-capacity');

const { parseGroup } = require('../scrapers/facebook-group');
const env = { SCRAPE_CREATORS_API_KEY: 'fixture' };
const proxies = { ...env, RAYOBYTE_PROXY_URL: 'primary', PROXY_URL: 'backup' };
const id = '366190054572553';
const url = 'https://www.facebook.com/groups/example';
const target = groupTarget({ group_id: id });
const sample = { success: true, name: 'Example', id, member_count: 0, privacy: { label: 'Public' },
    url, credits_charged: 7, credits_remaining: 9999, debug: 'secret' };
const charge = cost => assert.equal(cost, 1);
const options = { env, notify: () => {} };

function page(label = 'Public', total = '796,345 total members') {
    const nodes = [{ id, url, name: 'Example', privacy_info: { label: { text: label } } },
        { id: '999', name: 'Other', group_total_members_info_text: '8 total members' },
        { id, group_total_members_info_text: total, group_rules: { nodes: [{ id: '321', rule_title: 'Rule' }] },
            number_of_posts_in_last_day: 0, facepile_admin_profiles: { count: 1, edges: [
                { node: { id: '456', name: 'Admin', profile_picture: { uri: 'image' } } }
            ] } }];
    return '<link rel="canonical" href="' + url + '/about/">' + nodes.map(node =>
        '<script type="application/json">' + JSON.stringify({ data: { node } }) + '</script>').join('');
}

test('GET /v1/facebook/group validates public fragments, exact counts, aliases and staff', async t => {
    const slug = groupTarget({ url: url + '/about/?tracking=secret' });
    assert.deepEqual(groupTarget({ url: 'https://m.facebook.com/groups/' + id + '/' }), target);
    assert.deepEqual(groupTarget({ group_id: id, url }), target);
    assert.throws(() => parseGroup('<title>Log into Facebook</title>', target));
    assert.throws(() => parseGroup(page(), { group_id: '111' }));
    let calls = 0;
    t.mock.method(axios, 'get', async (path, config) => {
        assert.equal(path, 'https://www.facebook.com/groups/' + (++calls === 1 ? id : 'example') + '/about');
        assert.equal(config.maxRedirects, 0);
        assert.equal(config.proxy, false);
        return { data: page(), headers: { 'content-type': 'text/html' } };
    });
    const lookup = createGroup({ ...options, env: { PROXY_URL: 'http://proxy.test' }, fetchPage: assert.fail });
    for (const q of [target, slug]) {
        const { data } = await lookup(q, charge, 1);
        assert.equal(data.stats.member_count, 796345);
        assert.equal(data.stats.moderator_count, null);
        assert.equal(data.staff.administrators[0].id, '456');
        assert.equal(data.rules[0].title, 'Rule');
        assert.equal(data.activity.posts_last_day, 0);
        assert.equal(data.activity.posts_last_month, null);
    }
    assert.equal(calls, 2);
});

test('private groups stop immediately and rounded counts cannot become exact totals', async () => {
    let reads = 0;
    const lookup = createGroup({ env: proxies, notify: () => {}, read: async () => {
        reads++;
        return parseGroup(page('Private'), target);
    }, fetchPage: assert.fail });
    await assert.rejects(lookup(target, assert.fail, 1), { statusCode: 404 });
    assert.equal(reads, 1);
    const rounded = createGroup({ ...options, env: proxies, read: async () => parseGroup(page('Public', '796K members'), target),
        fetchPage: async () => sample });
    assert.equal((await rounded(target, charge, 1)).data.stats.member_count, 0);
});

test('incomplete primary falls through to backup, then managed only when necessary', async () => {
    const calls = [], alerts = [];
    const lookup = createGroup({ env: proxies, notify: e => alerts.push(e), read: async (_, proxy) => {
        calls.push(proxy);
        return calls.length === 2 ? sample : { ...sample, member_count: null };
    }, fetchPage: async q => { assert.equal(q.group_id, id); calls.push('managed'); return sample; } });
    await lookup(target, charge, 1);
    await lookup(target, charge, 1);
    assert.deepEqual(calls, ['primary', 'backup', 'primary', 'backup', 'managed']);
    assert.deepEqual(alerts.map(a => a.stage), ['Rayobyte', 'Decodo']);
    assert.ok(alerts.every(a => a.params.platform === 'Facebook'));
    for (const patch of [{ member_count: null }, { id: '999' }, { name: ' ' }]) {
        const bad = createGroup({ ...options, fetchPage: async () => ({ ...sample, ...patch }) });
        await assert.rejects(bad(target, assert.fail, 1), { statusCode: 502 });
    }
});

test('fresh by default, shared duplicates, failed debit and free provider hits', async () => {
    let calls = 0;
    const lookup = createGroup({ ...options, fetchPage: async () => ({ ...sample, cached: ++calls === 4 }) });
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
    const lookup = createGroup({ env, now: () => now, notify: e => alerts.push(e), fetchPage: async () => {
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

test('GET /v1/facebook/group HTTP validation, low balance, overload, timeout and logging', async () => {
    const app = express(), costs = [], alerts = [], logs = [];
    let jobs = 0;
    const lookup = createGroup({ ...options, notify: a => alerts.push(a), runLookup: async task => {
        if (++jobs === 2) throw new ProfileBusyError();
        return task();
    }, fetchPage: async q => {
        if (q.group_id === '123') throw Object.assign(Error('ScrapeCreators secret'), { code: 'ERR_CANCELED' });
        return sample;
    } });
    app.use('/v1', publicApiErrors, universalCacheMiddleware);
    app.get(endpoint, (req, res, next) => { req.user = { credits: Number(req.get('balance')) }; next(); },
        group({ lookup, chargeProfile: async (user, cost) => { costs.push(cost); return user.credits - cost; },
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
    for (const bad of [{}, { group_id: '1.1' }, { url: 'https://www.facebook.com.evil.org/groups/test' },
        { url: url + '/posts/1' }, { url, cache_max_age: '1d' }]) await send(bad, 400);
    await send(target, 403, 0);
    assert.equal((await send(target, 200)).stats.member_count, 0);
    await send(target, 503);
    await send({ group_id: '123' }, 504);
    assert.deepEqual(costs, [1]);
    assert.equal(logs.length, 9);
    assert.deepEqual(alerts.map(a => a.stage), ['Queue', 'ScrapeCreators', 'Endpoint']);
    assert.doesNotMatch(JSON.stringify([alerts, logs]), /secret|fixture|example|366190054572553/);
});
