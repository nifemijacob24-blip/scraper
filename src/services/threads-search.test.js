const test = require('node:test');
const assert = require('node:assert/strict');
const { targetFor } = require('../threads/routes');
const { normalize } = require('../scrapers/threads');
const { check } = require('./threads-checks');

check('search');

test('GET /v1/threads/search validates UTC bounds and filters the returned batch', () => {
    const { post } = require('./threads-checks');
    const { extract } = require('../scrapers/threads-public');
    const params = { query: 'coffee', start_date: '2025-01-01', end_date: '2025-01-01' };
    const target = targetFor('search', params);
    for (const end_date of ['2025-02-29', '2024-12-31', 'invalid']) {
        assert.throws(() => targetFor('search', { ...params, end_date }));
    }
    const edges = [post, { ...post, code: 'LaterPost', taken_at: post.taken_at + 86400 }]
        .map(item => ({ node: { thread: { thread_items: [{ post: item }] } } }));
    const raw = extract('search', [{ searchResults: { edges } }], target);
    assert.equal(normalize('search', raw, target, true).data.posts.length, 1);
    assert.equal(normalize('search', raw, {}, true).data.posts.length, 2);
});
