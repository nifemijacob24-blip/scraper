const test = require('node:test');
const assert = require('node:assert/strict');
const { targetFor } = require('../threads/routes');
const { normalize } = require('../scrapers/threads');
const { check } = require('./threads-checks');

check('profile');

test('GET /v1/threads/profile validates embedded profiles and forwards only explicit age', async t => {
    const { records, extract } = require('../scrapers/threads-public');
    const { createThreadsLookup } = require('./threads');
    const axios = require('axios');
    const { user, env } = require('./threads-checks');
    const target = targetFor('profile', { handle: '@Threads' });
    const html = '<script type="application/json">' + JSON.stringify({ __bbox: { result: { data: { user } } } }) + '</script>';
    assert.deepEqual(extract('profile', records(html), target), user);
    assert.throws(() => normalize('profile', { success: true, ...user, username: 'wrong' }, target));
    assert.throws(() => targetFor('profile', { handle: 'bad/name' }));
    const get = t.mock.method(axios, 'get', async () => ({ data: { success: true, ...user } }));
    const lookup = createThreadsLookup('profile', { env, notify: () => {} });
    await lookup(target, () => {}, 1);
    await lookup({ ...target, cache_max_age: '7d' }, () => {}, 1);
    assert.deepEqual(get.mock.calls.map(c => c.arguments[1].params), [{ handle: 'threads' }, { handle: 'threads', cache_max_age: '7d' }]);
});
