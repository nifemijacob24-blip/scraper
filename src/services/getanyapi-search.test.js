const test = require('node:test');
const assert = require('node:assert/strict');
const axios = require('axios');
const { createKeywordSearch } = require('./tiktok-keyword');
const { createUserSearch } = require('./tiktok-users');
const { createFollowers } = require('./tiktok-followers');
const { createComments } = require('./tiktok-comments');
const { createProfileVideos } = require('./tiktok-profile-videos');
const { createProfileRegion } = require('./tiktok-profile-region');
const { createShopLookup } = require('./tiktok-shop');
const { createTwitterLookup } = require('./twitter');
const { createLookup: facebook } = require('./facebook-profile');
const { createAdsLookup } = require('./facebook-ads');
const { createTrustpilotLookup } = require('./trustpilot-orchestrator');
const { createMapsLookup } = require('./gmaps');
const { createGoogleSearch } = require('./google-search');
const { createLookup: reddit } = require('./reddit-details');
const { ProfileBusyError } = require('./instagram-capacity');

const id = '7333333333333333333', handle = 'example', query = 'books';
const url = 'https://www.tiktok.com/@example/video/' + id;
const env = { GETANYAPI_KEY: 'fixture', SCRAPE_CREATORS_API_KEY: 'old' };
const options = { env, notify: () => {} };
const video = { id, url, caption: 'Example', views: 12, likes: 5, author: handle, authorHandle: handle,
    authorUserId: id, durationSeconds: 7 };
const product = { productId: id, title: 'Book', price: 14, currency: 'USD', sellerId: id };
const target = { id, region: 'US', url: 'https://www.tiktok.com/shop/pdp/' + id };
const community = { id, url: 'https://x.com/i/communities/' + id };
const shop = kind => opts => createShopLookup(kind, opts);
const twitter = kind => opts => createTwitterLookup(kind, opts);
const checks = [
    ['google.search', opts => createGoogleSearch({ ...opts, env: { GETANYAPI_KEY: opts.env.GETANYAPI_KEY } }),
        { query, page: 2, region: 'GB', date_posted: 'last-week' },
        { query, results: [{ title: 'Book', link: 'https://example.org', snippet: 'Text' }] },
        d => d.results[0].description === 'Text', { query, gl: 'gb', timeframe: '7d', page: 2 }],
    ['tiktok.search_keyword', createKeywordSearch, { query, sort_by: 'relevance', date_posted: 'this-week' },
        { videos: [video], nextCursor: 'opaque' }, d => d.videos[0].id === id && d.cursor === 'opaque',
        { query, sortBy: 'relevance', datePosted: 7, requireFields: ['nextCursor'] }],
    ['tiktok.search_users', createUserSearch, { query }, { users: [{ handle, userId: id }] }, d => d.users[0].uid === id],
    ['tiktok.followers', createFollowers, { handle }, { followers: [{ userId: id, username: handle }], nextCursor: 'token' },
        d => d.followers[0].uid === id && d.min_time === 'token'],
    ['tiktok.video_comments', createComments, { url, id, cursor: '0' },
        { comments: [{ id, text: 'nice', author: handle, videoId: id }], nextCursor: 'token' },
        d => d.comments[0].user.unique_id === handle && d.cursor === 'token', { url }],
    ['tiktok.profile_videos', createProfileVideos, { handle }, { videos: [video], nextCursor: 'opaque' },
        d => d.aweme_list[0].author.uid === id && d.max_cursor === 'opaque'],
    ['tiktok.profile_region', createProfileRegion, { handle },
        { handle, region: 'us', profileUrl: 'https://www.tiktok.com/@example' }, d => d.region === 'US'],
    ['tiktok_shop.product', shop('product'), target, product, d => d.product.title === 'Book'],
    ['tiktok_shop.product_reviews', shop('reviews'), { id, region: 'US', page: 2 },
        { totalReviews: 5, hasMore: false, reviews: [{ id, rating: 4, text: 'nice' }] },
        d => d.reviews[0].rating === 4, { url: target.url, region: 'US', page: 2 }],
    ['tiktok_shop.shop_products', shop('products'), { ...target, url: 'https://www.tiktok.com/shop/store/' + id },
        { shopName: 'Books', products: [product], hasMore: true, nextCursor: 'more' },
        d => d.shopInfo.shop_name === 'Books' && d.cursor === 'more'],
    ['tiktok_shop.search', shop('search'), { query, region: 'US', page: 1 },
        { items: [product] }, d => d.products[0].product_id === id, { query, country: 'US' }],
    ['twitter.community', twitter('community'), community, { id, name: 'Books', memberCount: 15 },
        d => d.rest_id === id && d.member_count === 15],
    ['twitter.community_tweets', twitter('communityTweets'), community,
        { tweets: [{ id, text: 'Books', authorHandle: handle, createdUtc: 1700000000 }] },
        d => d.tweets[0].author.handle === handle],
    ['facebook.profile_events', opts => facebook('profileEvents', opts), { url: 'https://www.facebook.com/example' },
        { events: [{ id, url: 'https://www.facebook.com/events/' + id, name: 'Books', startTimestamp: 1700000000 }],
            hasNextPage: false, totalCount: 1 }, d => d.events[0].id === id],
    ['facebook.ad_transcript', opts => createAdsLookup('transcript', opts), { id },
        { adId: id, transcriptAvailable: true, transcript: 'Read' }, d => d.transcript === 'Read'],
    ['trustpilot.search', opts => createTrustpilotLookup('search', opts), { query },
        { items: [{ domain: 'example.org', name: 'Books', url: 'https://www.trustpilot.com/review/example.org' }] },
        d => d.businesses[0].domain === 'example.org'],
    ['maps.reviews', opts => createMapsLookup('reviews', opts), { url: 'https://google.com/maps?cid=' + id, sort: 'highest', limit: 2 },
        { items: [{ reviewId: 'rev', author: 'Reader', createdUtc: 1700000000, rating: 4 }] },
        d => d.reviews[0].rating === 4, { placeId: id, sort: 'highestRanking', limit: 2, language: 'en' }]
];

for (const [sku, create, input, data, verify, request] of checks) {
    test('GetAnyAPI ' + sku + ' uses the configured provider once, charges once and rejects missing records', async t => {
        const mock = t.mock.method(axios, 'post', async () => ({
            data: { output: { found: true, data: { ...data, debug: 'secret' } }, costUsd: 99, provider: 'secret' }
        }));
        t.mock.method(axios, 'get', assert.fail);
        const lookup = create(options);
        const costs = [];
        const run = () => lookup(input, n => costs.push(n), 1);
        const [result, duplicate] = await Promise.all([run(), run()]);
        assert.equal(duplicate.credits_charged, 0);
        assert.equal(mock.mock.callCount(), 1);
        const [path, body, config] = mock.mock.calls[0].arguments;
        assert.equal(path, 'https://api.getanyapi.com/v1/run/' + sku);
        if (request) assert.deepEqual(body, request);
        assert.equal(config.headers.Authorization, 'Bearer fixture');
        assert.equal(config.maxRedirects, 0);
        assert.ok(verify(result.data));
        assert.doesNotMatch(JSON.stringify(result), /fixture|secret|costUsd/);
        mock.mock.mockImplementation(async () => ({ data: { output: { found: true, data: {} } } }));
        await assert.rejects(run(), { statusCode: 502 });
        assert.deepEqual(costs, [1]);
    });
}

test('GET /v1/reddit/subreddit/details retains weekly metrics and rejects wrong communities', async t => {
    let name = 'books';
    t.mock.method(axios, 'post', async () => ({ data: { output: { found: true,
        data: { name, id: 'abc', weeklyActiveUsers: 54, createdUtc: 1700000000 } } } }));
    const lookup = reddit(options);
    const run = () => lookup('books', null, { credits: 1 }, async () => 0);
    const result = await run();
    assert.equal(result.weekly_active_users, 54);
    assert.equal(result.subscribers, null);
    name = 'other';
    await assert.rejects(run());
});

test('GetAnyAPI errors never trigger another paid retry, overload, replay and stale cursors are free', async t => {
    let mode = 'fail';
    const alerts = [];
    const mock = t.mock.method(axios, 'post', async () => {
        if (mode === 'fail') throw Object.assign(Error('secret'), { response: { status: 403 } });
        return { data: { replayed: true, output: { found: true, data: {
            users: [{ userId: id, handle }], nextCursor: mode === 'stale' ? 'token' : null } } } };
    });
    t.mock.method(axios, 'get', assert.fail);
    const lookup = createUserSearch({ env, notify: e => alerts.push(e) });
    await assert.rejects(lookup({ query }, assert.fail, 1), { statusCode: 502 });
    assert.deepEqual(alerts.map(e => e.stage), ['GetAnyAPI', 'Endpoint']);
    mode = 'stale';
    await assert.rejects(lookup({ query, cursor: 'token' }, assert.fail, 1));
    mode = 'hit';
    assert.equal((await lookup({ query }, assert.fail, 1)).credits_charged, 0);
    const busy = createUserSearch({ ...options, runLookup: async () => { throw new ProfileBusyError(); } });
    await assert.rejects(busy({ query }, assert.fail, 1), ProfileBusyError);
    assert.equal(mock.mock.callCount(), 3);
});
