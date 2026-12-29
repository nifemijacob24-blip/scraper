const test = require('node:test');
const assert = require('node:assert/strict');
const axios = require('axios');
const { check, env, listing } = require('./gmaps-checks');
const { createMapsLookup } = require('./gmaps');
const { targetFor } = require('../gmaps/routes');
const { parseSearch, dataUrl } = require('../scrapers/gmaps-public');
const { normalize } = require('../scrapers/gmaps');
const { ProfileBusyError } = require('./instagram-capacity');

check('search');
const target = targetFor('search', { query: 'coffee', location: 'Austin, TX' });
const proxy = 'http://proxy.example:8080';
const configured = { ...env, RAYOBYTE_PROXY_URL: proxy };
const query = 'coffee in Austin, TX';
const preload = '<link rel="preload" href="/search?tbm=map&amp;q=coffee+in+Austin%2C+TX&amp;pb=!7i20!10b1">';

function place(i) {
    const p = [];
    p[78] = 'id' + i;
    p[11] = 'Coffee ' + i;
    p[39] = 'One St';
    p[9] = [null, null, 30, -97];
    p[13] = ['Cafe'];
    p[4] = [null, null, null, null, null, null, null, 4.5];
    p[7] = ['/url?q=https%3A%2F%2Fexample.org'];
    p[178] = [['555', null, null, '+1555']];
    return p;
}

function list(rows) {
    const data = [[query]];
    data[64] = rows.map(p => [null, p]);
    return ")]}'\n" + JSON.stringify(data);
}

test('GET /v1/gmaps/search uses one bounded public batch and returns distinct listings without a paid call', async t => {
    const calls = [];
    t.mock.method(axios, 'get', async (url, config) => {
        calls.push({ url: new URL(url), config });
        return { data: calls.length === 1 ? preload : list(Array.from({ length: 50 }, (_, i) => place(i))) };
    });
    const lookup = createMapsLookup('search', { env: configured, fetchPage: assert.fail, notify: () => {} });
    const { data } = await lookup(target, n => assert.equal(n, 1), 1);
    assert.equal(calls.length, 2);
    assert.equal(calls[0].config.signal, calls[1].config.signal);
    assert.equal(calls[1].config.maxRedirects, 0);
    assert.equal(calls[1].url.searchParams.get('pb'), '!7i50!10b1');
    assert.equal(data.total_results, 50);
    assert.deepEqual(data.listings[49], { title: 'Coffee 49', category: 'Cafe', address: 'One St', phone: '+1555',
        location: { lat: 30, lng: -97 }, website: 'https://example.org/', rating: 4.5, reviews_count: null });
});

test('GET /v1/gmaps/search validates input, data origin, query, coordinates, unique places and direct matches', () => {
    for (const params of [{ query: ['x'] }, { query: ' ' }, { query: 'x', location: ['TX'] }]) {
        assert.throws(() => targetFor('search', params));
    }
    assert.throws(() => dataUrl(preload.replace('/search', '//other.example/search'), target));
    assert.throws(() => dataUrl(preload.replace('coffee', 'shops'), target));
    assert.throws(() => parseSearch(list([place(1)]).replace('coffee', 'shops'), target));
    assert.throws(() => parseSearch(list([place(1), place(1)]), target));
    assert.throws(() => normalize([{ ...listing, location: { lat: 95, lng: 3 } }], target));
    const single = [];
    single[14] = place(42);
    assert.equal(parseSearch(JSON.stringify([[query, [single]]]), target)[0].title, 'Coffee 42');
    assert.equal(parseSearch(list([place(1), place(2)]), { ...target, limit: 1 }).length, 1);
});

test('GET /v1/gmaps/search skips consent-only proxy, cools down failures and never transfers overload', async () => {
    let now = 1, busy = false;
    const alerts = [], order = [];
    const lookup = createMapsLookup('search', { env: configured, now: () => now, notify: e => alerts.push(e),
        read: async (_, url) => {
            order.push(url);
            if (busy) throw new ProfileBusyError();
            throw Error('secret');
        },
        fetchPage: async () => { order.push('managed'); return [listing]; } });
    for (let i = 0; i < 4; i++) await lookup(target, n => assert.equal(n, 1), 1);
    assert.deepEqual(order, [proxy, 'managed', proxy, 'managed', proxy, 'managed', 'managed']);
    assert.deepEqual(alerts.map(a => a.stage), ['Rayobyte']);
    assert.doesNotMatch(JSON.stringify(alerts), /secret|proxy\.example/);
    now += 300001;
    busy = true;
    await assert.rejects(lookup(target, assert.fail, 1), ProfileBusyError);
    assert.equal(order.at(-1), proxy);
});

test('GET /v1/gmaps/search limits the managed actor and disables enrichment', async t => {
    const post = t.mock.method(axios, 'post', async () => ({ data: [listing] }));
    const lookup = createMapsLookup('search', { env, notify: () => {} });
    await lookup(target, () => {}, 1);
    const [url, body, config] = post.mock.calls[0].arguments;
    assert.match(url, /compass~crawler-google-places/);
    assert.deepEqual(body.searchStringsArray, ['coffee']);
    assert.equal(body.locationQuery, target.location);
    assert.equal(body.maxCrawledPlacesPerSearch, 50);
    assert.equal(body.maximumLeadsEnrichmentRecords, 0);
    assert.equal(config.params.maxItems, 50);
});
