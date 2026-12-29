const test = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const { IncomingMessage, ServerResponse } = require('node:http');
const { adsSearch, adsTarget } = require('../linkedin/ads-search');
const { createAdsLookup, endpoint } = require('./linkedin-ads-search');
const axios = require('axios');
const { publicApiErrors } = require('../utils/public-api-errors');
const { universalCacheMiddleware } = require('../../cacheMiddleware');
const { ProfileBusyError } = require('./instagram-capacity');

const { parseAds, normalize, publicParams } = require('../scrapers/linkedin-ads-search');
const env = { SCRAPE_CREATORS_API_KEY: 'fixture' };
const proxies = { ...env, RAYOBYTE_PROXY_URL: 'primary', PROXY_URL: 'backup' };
const target = { company: 'example' };
const item = { id: '123', advertiser: 'Example', description: 'News', totalImpressions: 0 };
const sample = { success: true, totalAds: 2, ads: [item], paginationToken: 'next+=', isLastPage: false,
    credits_charged: 5, debug: 'secret' };
const charge = cost => assert.equal(cost, 1);
const options = { env, notify: () => {} };

function card(id, next) {
    return '<li class="search-result-item"><div class="base-ad-preview-card" aria-label="Acme, Inc., Video Ad, View details">' +
        '<p class="commentary__content">Text</p><h2>Title</h2><a href="/ad-library/detail/' + id + '?trk=ad">View details</a>' +
        '</div></li><code id="paginationMetadata"><!--' +
        JSON.stringify({ paginationToken: next, isLastPage: !next }) + '--></code>';
}
const header = '<link rel="canonical" href="/ad-library/search?accountOwner=example">' +
    '<main><h2>2 ads match your search criteria</h2></main>';

test('GET /v1/linkedin/ads/search uses public page and continuation fragment without paid work', async t => {
    const calls = [];
    t.mock.method(axios, 'get', async (address, config) => {
        calls.push(address);
        assert.equal(config.proxy, false);
        assert.equal(config.maxRedirects, 0);
        assert.equal(config.params.accountOwner, 'example');
        if (calls.length === 1) return { data: header + card('123', 'next+=') };
        assert.equal(config.params.paginationToken, 'next+=');
        return { data: card('456', null) };
    });
    const lookup = createAdsLookup({ ...options, env: { PROXY_URL: 'http://proxy.test' }, fetchPage: assert.fail });
    const first = (await lookup(target, charge, 1)).data;
    const next = adsTarget({ ...target, pagination_token: first.pagination_token });
    const second = (await lookup(next, charge, 1)).data;
    assert.deepEqual(calls, ['https://www.linkedin.com/ad-library/search', 'https://www.linkedin.com/ad-library/searchPaginationFragment']);
    assert.equal(first.ads[0].advertiser.name, 'Acme, Inc.');
    assert.equal(first.ads[0].content.ad_type, 'Video Ad');
    assert.equal(first.total_ads, 2);
    assert.equal(second.total_ads, null);
    assert.equal(second.has_more, false);
    assert.deepEqual([first.ads[0].id, second.ads[0].id], ['123', '456']);
    assert.throws(() => parseAds(header + card('123', 'different'), next));
});

test('filters, date boundaries, confirmed empty results and stalled pagination', () => {
    const now = new Date('2026-12-28T15:00:00Z');
    const q = { companyId: '1035', keyword: 'cloud', countries: ' us,CA,us ', startDate: '2025-12-28', endDate: '2026-12-27' };
    assert.deepEqual(publicParams(adsTarget(q, now)), { companyIds: '1035', keyword: 'cloud', countries: 'US,CA',
        dateOption: 'custom-date-range', startdate: q.startDate, enddate: q.endDate });
    for (const patch of [{ startDate: '2025-12-27' }, { endDate: '2026-12-28' }, { endDate: '2026-02-30' },
        { endDate: undefined }, { startDate: '2026-12-27', endDate: '2026-12-26' }]) {
        assert.throws(() => adsTarget({ ...q, ...patch }, now));
    }
    assert.throws(() => parseAds(header + card('123', 'x'), { company: 'wrong' }));
    assert.throws(() => parseAds(header + card('123', 'x').replace('paginationMetadata', 'missing'), target));
    const empty = parseAds(header.replace('2 ads match your search criteria', 'No results found'), target);
    assert.equal(normalize(empty, target, true).data.total_ads, 0);
    for (const patch of [{ ads: [] }, { ads: [item, item] }, { ads: [{ id: '1' }] }, { paginationToken: null }]) {
        assert.throws(() => normalize({ ...sample, ...patch }, target));
    }
    assert.throws(() => normalize(sample, { ...target, paginationToken: sample.paginationToken }));
});

test('Rayobyte then Decodo then managed, independent cooldowns and safe paid output', async () => {
    const calls = [], alerts = [];
    const lookup = createAdsLookup({ env: proxies, notify: e => alerts.push(e.stage),
        read: async (q, proxy) => { calls.push(proxy); return calls.length === 2 ? sample : {}; },
        fetchPage: async () => { calls.push('paid'); return sample; } });
    const result = await lookup(target, charge, 1);
    assert.equal(result.data.ads[0].performance.total_impressions, 0);
    for (let i = 0; i < 3; i++) await lookup(target, charge, 1);
    assert.deepEqual(calls, ['primary', 'backup', 'primary', 'backup', 'paid', 'primary', 'backup', 'paid', 'backup', 'paid']);
    assert.deepEqual(alerts, ['Rayobyte', 'Decodo']);
});

test('fresh by default, shared duplicates, failed debit and free provider hits', async () => {
    let calls = 0;
    const lookup = createAdsLookup({ ...options, fetchPage: async () => ({ ...sample, cached: ++calls === 4 }) });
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
    const lookup = createAdsLookup({ ...options, now: () => now, notify: e => alerts.push(e), fetchPage: async () => {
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

test('GET /v1/linkedin/ads/search HTTP validation, low balance, overload, timeout and logging', async () => {
    const app = express(), costs = [], alerts = [], logs = [];
    let jobs = 0;
    const lookup = createAdsLookup({ ...options, notify: a => alerts.push(a), runLookup: async task => {
        if (++jobs === 2) throw new ProfileBusyError();
        return task();
    }, fetchPage: async q => {
        if (q.company === 'timeout') throw Object.assign(Error('ScrapeCreators secret'), { code: 'ERR_CANCELED' });
        return sample;
    } });
    app.use('/v1', publicApiErrors, universalCacheMiddleware);
    app.get(endpoint, (req, res, next) => { req.user = { credits: Number(req.get('balance')) }; next(); },
        adsSearch({ lookup, chargeProfile: async (user, cost) => { costs.push(cost); return user.credits - cost; },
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
    for (const bad of [{}, { company: ' ' }, { ...target, paginationToken: ' ' }, { companyId: '2x' },
        { ...target, countries: 'abc' }, { ...target, startDate: 'yesterday' }, { ...target, cache_max_age: '1d' }]) {
        await send(bad, 400);
    }
    await send(target, 403, 0);
    assert.equal((await send(target, 200)).ads.length, 1);
    await send(target, 503);
    await send({ company: 'timeout' }, 504);
    assert.deepEqual(costs, [1]);
    assert.equal(logs.length, 11);
    assert.deepEqual(alerts.map(a => a.stage), ['Queue', 'ScrapeCreators', 'Endpoint']);
    assert.doesNotMatch(JSON.stringify([alerts, logs]), /secret|fixture|example/);
});
