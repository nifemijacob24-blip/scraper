const test = require('node:test');
const assert = require('node:assert/strict');
const { checks, communityUrl, tweet } = require('./twitter-checks');
const { twitterTarget } = require('../twitter/routes');
const { normalize } = require('../scrapers/twitter');

const query = { url: communityUrl };
const sample = { success: true, tweets: [{ ...tweet, view_count: '15', user: {
    rest_id: tweet.user.id_str, core: { screen_name: 'example', name: 'Example' } } }] };
checks('communityTweets', query, sample);

test('community tweets preserve IDs, map engagement and reject partial feeds', () => {
    const q = twitterTarget('communityTweets', query);
    const row = normalize('communityTweets', sample, q).data.tweets[0];
    assert.equal(row.id, tweet.id_str);
    assert.equal(row.stats.views, 15);
    assert.equal(row.stats.likes, 0);
    assert.equal(row.stats.replies, null);
    assert.equal(row.author.handle, 'example');
    assert.throws(() => normalize('communityTweets', { ...sample, tweets: [tweet, tweet] }, q));
    assert.throws(() => normalize('communityTweets', { ...sample, community_id: '42' }, q));
    assert.equal(normalize('communityTweets', { ...sample, tweets: [] }, q).data.total_returned, 0);
});
