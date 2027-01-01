const test = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const { IncomingMessage, ServerResponse } = require('node:http');
const { mountAds } = require('../facebook/ads');
const { endpoints, createAdsLookup } = require('./facebook-ads');
const { publicApiErrors } = require('../utils/public-api-errors');
const { universalCacheMiddleware } = require('../../cacheMiddleware');
const { ProfileBusyError } = require('./instagram-capacity');

const env = { SCRAPE_CREATORS_API_KEY: 'fixture' };
const gateways = { ...env, PROXY_URL: 'decodo', RAYOBYTE_PROXY_URL: 'rayobyte' };
const id = '12345678901234567890', pageId = '45';
const snapshot = { page_id: pageId, page_name: 'Example', body: { text: 'One<br>Two' } };
const row = { snapshot, ad_archive_id: id, is_active: false };

function documentFor(kind, overrides = {}, connection, metadata = {}) {
    const ad = { ...row, is_active: true, gated_type: 'ELIGIBLE', start_date: 1700000000, ...overrides };
    const entryPointParams = { searchType: kind === 'company' ? 'page' : 'keyword_unordered',
        country: 'ALL', adType: 'all', activeStatus: 'active', mediaType: 'all', viewAllPageID: pageId,
        queryString: 'shoes' };
    const main = kind === 'ad' ? { deeplink_ad_archive_result: { deeplink_ad_archive: ad } } :
        { search_results_connection: connection ?? { count: 7, edges: [{ node: { collated_results: [ad] } }],
            page_info: { has_next_page: true, end_cursor: 'public+/=' } } };
    const data = { ad_library_main: main, xfb_ad_library_is_captcha_required: false, ...metadata };
    const body = { require: [{ entryPointRoot: { entryPointParams } }, { __bbox: { result: { data } } }] };
    return '<script type="application/json">' + JSON.stringify(body) + '</script>';
}

module.exports = function check(kind) {
    const list = ['company', 'search'].includes(kind);
    const endpoint = endpoints[kind];
    const name = (list ? 'GET/POST ' : 'GET ') + endpoint;
    const target = list ? kind === 'search' ? { query: 'shoes' } : { pageId } : { id };
    const result = kind === 'ad' ? { snapshot, adArchiveID: id, isActive: true } :
        kind === 'transcript' ? { data: { ad_id: id, transcript_available: true, transcript: 'sample' } } :
        { [kind === 'company' ? 'results' : 'searchResults']: [row], searchResultsCount: 5, cursor: 'next+/=' };
    const payload = { ...result, success: true, credits_remaining: 9999, credits_charged: 5, debug: 'secret' };

    if (kind === 'company') test(name + ' stops on confirmed empty pages without a debit or alert', async () => {
        const app = express(), calls = [], logs = [], alerts = [];
        const empty = { count: 0, edges: [], page_info: { has_next_page: false, end_cursor: 'unused' } };
        const noVisibleRows = { count: 52, edges: [], page_info: { has_next_page: true, end_cursor: 'opaque' } };
        const emptyLastPage = { count: 2, edges: [], page_info: { has_next_page: false, end_cursor: '' } };
        const pageInfo = { page_is_deleted: false, has_blank_ads: false, hidden_ads: 0 };
        const metadata = { ad_library_page_info: { page_info: pageInfo },
            ad_library_system_status: { system_status: { status: 'NO_KNOWN_ISSUES' } } };
        const page = { ads: [], has_more: false, cursor: null };
        app.use('/v1', publicApiErrors, universalCacheMiddleware, (req, res, next) => {
            req.user = { credits: 7449 };
            next();
        });
        mountAds(app, { env: gateways, notify: e => alerts.push(e), chargeProfile: assert.fail,
            logApiRequest: async (_, path, cost) => logs.push([path, cost]),
            read: async (q, proxy) => {
                calls.push(proxy);
                if (q.companyName === 'DORIGENN') return documentFor(kind, {}, emptyLastPage, metadata);
                return q.companyName ? documentFor(kind, {}, noVisibleRows, metadata) : documentFor(kind, {}, empty);
            },
            fetchPage: async q => {
                calls.push('managed');
                return q.cursor ? { success: true, results: [], cursor: null, credits_charged: 5 } :
                    { success: true, ...page, credits_remaining: 9999, credits_charged: 0 };
            } });
        for (const params of [target, { ...target, companyName: 'Example', country: 'ALL' },
            { ...target, companyName: 'DORIGENN', country: 'ALL' },
            { companyName: 'Example' }, { ...target, cursor: 'next' }]) {
            const req = new IncomingMessage(null), res = new ServerResponse(req);
            req.method = params === target ? 'GET' : 'POST';
            req.url = endpoint;
            if (req.method === 'GET') req.url += '?' + new URLSearchParams(params);
            else req.body = params;
            const raw = await new Promise((resolve, reject) => { res.end = resolve; app.handle(req, res, reject); });
            assert.equal(res.statusCode, 200);
            assert.deepEqual(JSON.parse(raw), { success: true, credits_remaining: 7449, credits_charged: 0, ...page });
        }
        assert.deepEqual(calls, ['decodo', 'decodo', 'decodo', 'managed', 'managed']);
        assert.deepEqual(alerts, []);
        assert.deepEqual(logs, Array(5).fill([endpoint, 0]));

        const { parseLibrary } = require('../scrapers/facebook-ad-library');
        for (const change of [{ xfb_ad_library_is_captcha_required: true }, { ad_library_system_status: null },
            { ad_library_page_info: null }, ...[{ hidden_ads: 1 }, { has_blank_ads: true }, { page_is_deleted: true }]
                .map(flags => ({ ad_library_page_info: { page_info: { ...pageInfo, ...flags } } }))]) {
            assert.throws(() => parseLibrary(documentFor(kind, {}, noVisibleRows, { ...metadata, ...change }), kind, target));
            assert.throws(() => parseLibrary(documentFor(kind, {}, emptyLastPage, { ...metadata, ...change }), kind, target));
        }
        assert.throws(() => parseLibrary(documentFor(kind, {}, noVisibleRows, metadata), kind, { pageId: '99' }));
        for (const change of [{ count: 1 }, { page_info: null }, { page_info: { has_next_page: true } }]) {
            assert.throws(() => parseLibrary(documentFor(kind, {}, { ...empty, ...change }), kind, target));
        }
        const { normalize } = require('../scrapers/facebook-ads');
        for (const partial of [{ results: [] }, { ...page, searchResultsCount: 2 }, { ...page, has_more: true },
            { ...page, cursor: 'next' }, { ...page, error: 'failed' }]) {
            assert.throws(() => normalize(kind, { success: true, ...partial }, target));
        }
    });

    if (kind !== 'transcript') {
        const [primary, backup] = kind === 'company' ? ['Decodo', 'Rayobyte'] : ['Rayobyte', 'Decodo'];
        const first = primary.toLowerCase(), second = backup.toLowerCase();
        test(name + ' validates ' + primary + ', recovers via ' + backup + ', then uses managed only when needed', async () => {
            const attempts = [], alerts = [];
            let fail = false;
            const lookup = createAdsLookup(kind, { env: gateways, notify: e => alerts.push(e), read: async (q, proxy) => {
                attempts.push(proxy);
                if (fail) throw Error('secret');
                return proxy === first ? documentFor(kind, { gated_type: 'RESTRICTED' }) : documentFor(kind);
            }, fetchPage: async () => { attempts.push('managed'); return payload; } });
            const reply = await lookup(target, n => assert.equal(n, 1), 1);
            assert.equal(list ? reply.data.ads[0].id : reply.data.ad_id, id);
            assert.deepEqual(attempts, [first, second]);
            fail = true;
            for (let n = 0; n < 3; n++) await lookup(target, () => {}, 1);
            assert.deepEqual(attempts.slice(2), [first, second, 'managed', first, second, 'managed', second, 'managed']);
            assert.deepEqual(alerts.map(a => a.stage), [primary, backup]);
            assert.doesNotMatch(JSON.stringify(alerts), /secret/);
        });

        test(name + ' bypasses a busy browser for six distinct requests and shares a duplicate', async () => {
            const runBrowser = require('./instagram-capacity').createQueue(1, 4, 1000, 'browser');
            let release;
            const active = runBrowser(() => new Promise(resolve => { release = resolve; }));
            const alerts = [], costs = [], calls = [];
            const lookup = createAdsLookup(kind, { env: gateways, runBrowser, notify: e => alerts.push(e),
                read: async () => documentFor(kind), fetchPage: async q => {
                    calls.push(q);
                    return list ? payload : { ...payload, adArchiveID: q.id };
                } });
            try {
                const run = i => lookup({ ...target, ...(list ? { country: ['US','GB','CA','NG','FR','DE'][i] } :
                    { id: String(i + 1) }) }, n => costs.push(n), 1);
                const requests = [0, 1, 2, 3, 4, 5, 0].map(run);
                const results = await Promise.all(requests);
                assert.equal(calls.length, 6);
                assert.equal(results.at(-1).credits_charged, 0);
                assert.deepEqual(costs, Array(calls.length).fill(1));
                assert.deepEqual(alerts, []);
            } finally {
                release();
                await active;
            }
            await lookup(target, n => assert.equal(n, 1), 1);
            assert.equal(calls.length, 6);
        });

        test(name + ' stops after public success and propagates unrelated local overload', async () => {
            let reads = 0;
            const options = { env: gateways, notify: () => {}, fetchPage: assert.fail,
                read: async () => { reads++; return documentFor(kind); } };
            const lookup = createAdsLookup(kind, options);
            await lookup(target, n => assert.equal(n, 1), 1);
            assert.equal(reads, 1);
            const busy = createAdsLookup(kind, { ...options, runBrowser: async () => { throw new ProfileBusyError(); } });
            await assert.rejects(busy(target, assert.fail, 1), ProfileBusyError);
            const { parseLibrary } = require('../scrapers/facebook-ad-library');
            const unrelated = kind === 'ad' ? { id: '12' } : kind === 'company' ? { pageId: '12' } : { query: 'other' };
            assert.throws(() => parseLibrary(documentFor(kind), kind, unrelated));
            assert.throws(() => parseLibrary(documentFor(kind).replace('required":false', 'required":true'), kind, target));
            if (list) assert.throws(() => parseLibrary(documentFor(kind).replace('public+/=', ''), kind, target));
        });
    }

    if (kind !== 'ad') test(name + ' avoids browser work for managed-only modes', async () => {
        let calls = 0, browsers = 0;
        const lookup = createAdsLookup(kind, { env: gateways, notify: () => {},
            runBrowser: () => { browsers++; throw Error('unexpected'); },
            fetchPage: async () => { calls++; return payload; } });
        await lookup(list ? { ...target, cursor: 'public+/=' } : target, () => {}, 1);
        if (kind === 'company') await lookup({ companyName: 'Example' }, () => {}, 1);
        assert.equal(calls, kind === 'company' ? 2 : 1);
        assert.equal(browsers, 0);
    });

    test(name + ' validates HTTP input, handles overload and returns only customer billing', async () => {
        const app = express(), logs = [], calls = [], costs = [], alerts = [];
        let busy = false;
        app.use('/v1', publicApiErrors, universalCacheMiddleware, (req, res, next) => {
            req.user = { credits: Number(req.headers.balance) };
            next();
        });
        mountAds(app, { env, notify: e => alerts.push(e), logApiRequest: async (_, path, n) => logs.push([path, n]),
            chargeProfile: async (user, cost) => { costs.push(cost); return user.credits - cost; },
            runLookup: async task => { if (busy) throw new ProfileBusyError(); return task(); },
            fetchPage: async q => { calls.push(q); return payload; } });
        async function send(params, status, method = 'GET', balance = 9) {
            const req = new IncomingMessage(null);
            req.method = method;
            req.url = endpoint;
            req.headers.balance = String(balance);
            if (method === 'POST') req.body = params;
            else req.url += '?' + new URLSearchParams(params);
            const res = new ServerResponse(req);
            const raw = await new Promise((resolve, reject) => { res.end = resolve; app.handle(req, res, reject); });
            assert.equal(res.statusCode, status);
            assert.equal(res.getHeader('cache-control'), 'private, no-store');
            if (busy) assert.equal(res.getHeader('retry-after'), '5');
            const body = JSON.parse(raw);
            assert.doesNotMatch(JSON.stringify(body), /secret|9999|scrapecreators/i);
            assert.equal(body.credits_charged, status === 200 ? 1 : 0);
            return body;
        }
        await send({}, 400);
        await send({ ...target, cache_max_age: list ? '1d' : '2d' }, 400);
        await send(list ? { ...target, start_date: '2026-02-30' } : { url: 'https://example.org/ads/library?id=123' }, 400);
        await send(target, 403, 'GET', 0);
        assert.equal(calls.length, 0);
        const response = await send(list ? target : { url: 'https://www.facebook.com/ads/library/?id=' + id + '&ref=x' }, 200);
        assert.equal(response.credits_remaining, 8);
        assert.equal(list ? response.ads[0].id : response.ad_id, id);
        if (list) {
            await send({ ...target, trim: false, country: 'us' }, 200, 'POST');
            assert.equal(calls[1].method, 'POST');
            assert.equal(calls[1].country, 'US');
            await send(target, 405, 'PUT');
        } else assert.equal(calls[0].id, id);
        busy = true;
        await send(target, 503);
        assert.deepEqual(costs, list ? [1, 1] : [1]);
        assert.equal(logs.length, list ? 7 : 6);
        assert.deepEqual(alerts.map(a => a.stage), ['Queue']);
    });

    test(name + ' shares concurrent requests, isolates opt-in caching and rejects incomplete pages', async () => {
        let calls = 0;
        const options = { env, notify: () => {}, fetchPage: async () => { calls++; return payload; } };
        const lookup = createAdsLookup(kind, options);
        const charge = n => assert.equal(n, 1);
        const [a, b] = await Promise.all([lookup(target, charge, 1), lookup(target, assert.fail, 1)]);
        assert.deepEqual([a.credits_charged, b.credits_charged], [1, 0]);
        await lookup(target, charge, 1);
        assert.equal(calls, 2);
        if (list) {
            await assert.rejects(lookup({ ...target, cursor: 'next+/=' }, assert.fail, 1), { statusCode: 502 });
        } else {
            const cached = { ...target, cache_max_age: '1d' };
            await lookup(cached, charge, 1);
            await lookup(cached, assert.fail, 1);
            await lookup(target, charge, 1);
            assert.equal(calls, 4);
            await assert.rejects(lookup({ id: '99' }, assert.fail, 1), { statusCode: 502 });
        }
        const hit = createAdsLookup(kind, { ...options, fetchPage: async () => ({ ...payload, cached: true }) });
        assert.equal((await hit(target, assert.fail, 1)).credits_charged, 0);
        const bad = createAdsLookup(kind, { ...options, fetchPage: async () => ({ success: true }) });
        await assert.rejects(bad(target, assert.fail, 1), { statusCode: 502 });
        await assert.rejects(lookup(target, () => { throw Error('debit'); }, 1), /debit/);
    });

    test(name + ' managed fallback sanitizes alerts and recovers after five minutes', async () => {
        const alerts = [];
        let clock = 1, calls = 0;
        const lookup = createAdsLookup(kind, { env, now: () => clock, notify: e => alerts.push(e), fetchPage: async () => {
            if (++calls <= 3) throw Object.assign(Error('secret'), { code: 'ETIMEDOUT' });
            return payload;
        } });
        for (let n = 0; n < 4; n++) await assert.rejects(lookup(target, assert.fail, 1), { statusCode: n < 3 ? 504 : 502 });
        assert.equal(calls, 3);
        assert.deepEqual(alerts.map(e => e.stage), ['ScrapeCreators', 'Endpoint']);
        assert.doesNotMatch(JSON.stringify(alerts), /secret|fixture/);
        clock += 300001;
        await lookup(target, () => {}, 1);
    });
};
