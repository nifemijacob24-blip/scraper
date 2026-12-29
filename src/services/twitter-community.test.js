const test = require('node:test');
const assert = require('node:assert/strict');
const { checks, communityUrl } = require('./twitter-checks');
const { twitterTarget } = require('../twitter/routes');
const { normalize } = require('../scrapers/twitter');

const query = { url: communityUrl };
const sample = { success: true, name: 'News', member_count: 0, rest_id: communityUrl.split('/').pop() };
checks('community', query, sample, [{ url: 'https://x.com/i/communities/123/a' }]);

test('community identity is enforced and provider account data stays private', () => {
    const target = twitterTarget('community', query);
    const data = normalize('community', { ...sample, credits_remaining: 999, debug: 'secret' }, target).data;
    assert.deepEqual(data, { name: sample.name, rest_id: sample.rest_id, member_count: 0 });
    assert.throws(() => normalize('community', sample, { id: '1' }));
    assert.throws(() => normalize('community', { ...sample, member_count: null }, target));
});
