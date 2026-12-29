const test = require('node:test');
const assert = require('node:assert/strict');
const axios = require('axios');
const { check, env, review } = require('./gmaps-checks');
const { createMapsLookup } = require('./gmaps');
const { targetFor } = require('../gmaps/routes');
const { normalize } = require('../scrapers/gmaps');

check('reviews');
const url = 'https://www.google.com/maps/place/Example';

test('GET /v1/gmaps/reviews calls only the bounded reviews actor and translates sort values', async t => {
    const post = t.mock.method(axios, 'post', async () => ({ data: [review] }));
    const get = t.mock.method(axios, 'get', assert.fail);
    const lookup = createMapsLookup('reviews', { env: { ...env, RAYOBYTE_PROXY_URL: 'unused' }, notify: () => {} });
    for (const [sort, expected] of [[undefined, 'newest'], ['Relevant', 'mostRelevant'],
        ['highest', 'highestRanking'], ['lowest', 'lowestRanking']]) {
        const result = await lookup(targetFor('reviews', { url, sort }), n => assert.equal(n, 1), 1);
        const [path, body, config] = post.mock.calls.at(-1).arguments;
        assert.match(path, /compass~google-maps-reviews-scraper/);
        assert.deepEqual(body.startUrls, [{ url }]);
        assert.equal(body.maxReviews, 10);
        assert.equal(body.reviewsSort, expected);
        assert.equal(config.params.timeout, 9);
        assert.equal(config.params.maxItems, 10);
        assert.equal(config.maxRedirects, 0);
        assert.equal(result.data.sort, sort?.toLowerCase() ?? 'newest');
        assert.deepEqual(result.data.reviews[0], { review_id: 'id1', author_name: 'Example', text: 'Helpful',
            rating: 5, date_text: '2026-12-01', likes: null, owner_response: null, photos: [] });
    }
    assert.equal(get.mock.callCount(), 0);
    assert.equal(post.mock.callCount(), 4);
});

test('GET /v1/gmaps/reviews rejects unsupported URLs and invalid sorting before work', () => {
    for (const input of ['https://google.com.evil.example/maps/place/x', 'https://user@google.com/maps/place/x',
        'https://google.com/maps/search/coffee', url + '?continue=elsewhere', 'https://google.com/maps?cid=1&cid=2',
        'https://google.com/maps?cid=invalid', [url]]) {
        assert.throws(() => targetFor('reviews', { url: input }));
    }
    for (const sort of ['random', 'constructor', ['highest']]) assert.throws(() => targetFor('reviews', { url, sort }));
});

test('GET /v1/gmaps/reviews checks place identity, long IDs and incomplete reviews', () => {
    const cid = '15792902229432439309';
    const target = targetFor('reviews', { url: 'https://google.com/maps?cid=' + cid });
    assert.equal(normalize([{ ...review, cid }], target).data.place_url, target.url);
    for (const change of [{ cid: '1' }, { reviewId: null }, { stars: 6 }, { publishedAtDate: null },
        { reviewImageUrls: ['javascript:invalid'] }]) {
        assert.throws(() => normalize([{ ...review, cid, ...change }], target));
    }
    const byId = targetFor('reviews', { url: 'https://google.com/maps/search/?query_place_id=ChIJexample' });
    assert.throws(() => normalize([review], byId));
    assert.throws(() => normalize([{ ...review, placeId: 'ChIJanother' }], byId));
    assert.throws(() => normalize([{ ...review, placeId: 'ChIJexample' },
        { ...review, placeId: 'ChIJanother', reviewId: 'id2' }], byId));
});

test('GET /v1/gmaps/reviews rejects mixed places and incorrect sort order', () => {
    const other = { ...review, reviewId: 'id2', stars: 3, publishedAtDate: '2026-12-02' };
    const target = targetFor('reviews', { url });
    assert.throws(() => normalize([review, other], target));
    assert.throws(() => normalize([review, other], { ...target, sort: 'lowest' }));
    assert.throws(() => normalize([other, review], { ...target, sort: 'highest' }));
    assert.throws(() => normalize([{ ...other, cid: '2' }, { ...review, cid: '1' }], target));
    assert.equal(normalize([other, review], target).data.total_reviews_extracted, 2);
});
