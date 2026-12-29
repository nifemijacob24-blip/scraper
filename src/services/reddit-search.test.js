const test = require('node:test');
const assert = require('node:assert/strict');
const axios = require('axios');
const { searchTarget } = require('../reddit/search');
const { createRedditSearch } = require('./reddit-search');

test('GET /v1/reddit/search supports both filters, aliases and pagination without sharing different pages', async t => {
    const calls = [], costs = [];
    const lookup = createRedditSearch({ env: { GETANYAPI_KEY: 'fixture' }, notify: () => {} });
    t.mock.method(axios, 'post', async (url, input) => {
        calls.push([url, input]);
        const row = { id: input.cursor ? 'b' : 'a', title: 'Books', permalink: '/r/books/comments/a',
            author: 'reader', body: 'Hello', createdUtc: 1700000000 };
        const data = url.endsWith('search_comments') ? { comments: [row] } :
            { posts: [row], nextCursor: input.cursor ? null : 'page2' };
        return { data: { output: { found: true, data } } };
    });
    const run = input => lookup(searchTarget(input), n => costs.push(n), 1);
    const [first, duplicate] = await Promise.all([run({ q: 'books' }), run({ query: 'books' })]);
    assert.equal(duplicate.credits_charged, 0);
    assert.equal(first.data.posts[0].id, 'a');
    assert.equal((await run({ query: 'books', after: first.data.cursor })).data.posts[0].id, 'b');
    assert.equal(calls[1][1].cursor, 'page2');
    assert.equal((await run({ q: 'books', filter: 'comments' })).data.comments[0].body, 'Hello');
    assert.deepEqual(calls[2][1], { query: 'books' });
    assert.deepEqual(costs, [1, 1, 1]);
    for (const bad of [{ query: [] }, { filter: 'wrong' }, { cursor: [] }, { cache_max_age: '1d' }]) {
        assert.throws(() => searchTarget({ query: 'books', ...bad }));
    }
});
