const test = require('node:test');
const assert = require('node:assert/strict');
const { checks, url, tweet, sampleTweet, options, charge, proxies } = require('./twitter-checks');
const { twitterTarget } = require('../twitter/routes');
const { normalize } = require('../scrapers/twitter');

const { createTwitterLookup } = require('./twitter');
checks('tweet', { url }, { ...sampleTweet, success: true }, [{ url: url.replace('status', 'other') }]);

test('tweet lookup never substitutes a different tweet and skips timeline for ID-only URLs', async () => {
    const q = twitterTarget('tweet', { url: url + '?ref=test' });
    assert.equal(q.url, url);
    const data = normalize('tweet', [tweet], q, true).data;
    assert.equal(data.rest_id, q.id);
    assert.equal(data.views, null);
    assert.equal(data.core.user_results.result.rest_id, tweet.user.id_str);
    assert.throws(() => normalize('tweet', [tweet], { ...q, id: '123' }, true));
    assert.throws(() => normalize('tweet', { ...sampleTweet, success: true }, { ...q, id: '123' }));
    assert.throws(() => normalize('tweet', { ...sampleTweet, success: true,
        core: { user_results: { result: { privacy: { protected: true } } } } }, q), { statusCode: 404 });
    const calls = [];
    const lookup = createTwitterLookup('tweet', { ...options, env: proxies,
        read: async (_, p) => { calls.push(p); return [{ ...tweet, id_str: '123' }]; },
        fetchPage: async () => { calls.push('managed'); return { ...sampleTweet, success: true }; } });
    await lookup(q, charge, 1);
    await lookup(twitterTarget('tweet', { url: 'https://twitter.com/i/web/status/' + q.id }), charge, 1);
    assert.deepEqual(calls, ['primary', 'backup', 'managed', 'managed']);
});
