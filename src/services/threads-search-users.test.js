const test = require('node:test');
const assert = require('node:assert/strict');
const { targetFor } = require('../threads/routes');
const { normalize } = require('../scrapers/threads');
const { check } = require('./threads-checks');

check('users');

test('GET /v1/threads/search/users only accepts user results and preserves string IDs', () => {
    const { user } = require('./threads-checks');
    const { extract } = require('../scrapers/threads-public');
    const target = targetFor('users', { query: 'threads' });
    assert.equal(extract('users', [{ searchResults: { edges: [] } }], target), undefined);
    const raw = extract('users', [{ xdt_api__v1__users__search_connection: { edges: [{ node: user }] } }], target);
    assert.equal(normalize('users', raw, target, true).data.users[0].pk, user.pk);
    assert.throws(() => normalize('users', { users: [{}] }, target, true));
    assert.throws(() => targetFor('users', { query: ['bad'] }));
});
