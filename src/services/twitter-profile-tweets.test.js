const test = require('node:test');
const assert = require('node:assert/strict');
const { checks, sampleTweet, tweet } = require('./twitter-checks');
const { twitterTarget } = require('../twitter/routes');
const { normalize } = require('../scrapers/twitter');

const { parseTimeline } = require('../scrapers/twitter');
checks('profileTweets', { handle: 'example' }, { success: true, tweets: [sampleTweet] });

test('public timeline returns only matching unique IDs and honors trim', () => {
    const doc = { props: { pageProps: { timeline: { entries: [{ content: { tweet } }] } } } };
    const list = parseTimeline('<script id="__NEXT_DATA__">' + JSON.stringify(doc) + '</script>');
    const q = twitterTarget('profileTweets', { handle: '@Example', trim: 'true' });
    const result = normalize('profileTweets', list, q, true).data;
    assert.equal(result.total_returned, 1);
    assert.equal(result.tweets[0].url, 'https://x.com/Example/status/' + tweet.id_str);
    assert.ok(!result.tweets[0].core);
    assert.throws(() => parseTimeline('<title>Log in</title>'));
    assert.throws(() => normalize('profileTweets', list, { handle: 'other' }, true));
    assert.throws(() => normalize('profileTweets', [tweet, tweet], q, true));
    const managed = { success: true, tweets: [{ ...sampleTweet, url: 'https://x.com/other/status/' + tweet.id_str }] };
    assert.throws(() => normalize('profileTweets', managed, q));
});
