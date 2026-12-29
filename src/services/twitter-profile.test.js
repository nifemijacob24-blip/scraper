const test = require('node:test');
const assert = require('node:assert/strict');
const { checks, user, tweet } = require('./twitter-checks');
const { twitterTarget } = require('../twitter/routes');
const { normalize } = require('../scrapers/twitter');

const query = { handle: '@Example' };
checks('profile', query, { success: true, legacy: user, rest_id: user.id_str }, [{ handle: 'bad/value' }]);

test('public profile verifies the handle, counts and public visibility', () => {
    const q = twitterTarget('profile', query);
    assert.equal(q.handle, 'Example');
    const data = normalize('profile', [tweet], q, true).data;
    assert.equal(data.rest_id, user.id_str);
    assert.equal(data.core.screen_name, user.screen_name);
    assert.equal(data.legacy.followers_count, 32);
    assert.throws(() => normalize('profile', [tweet], { handle: 'wrong' }, true));
    const modified = patch => normalize('profile', [{ user: { ...user, ...patch } }], q, true);
    assert.throws(() => modified({ followers_count: undefined }));
    assert.throws(() => modified({ protected: true }), { statusCode: 404 });
});
