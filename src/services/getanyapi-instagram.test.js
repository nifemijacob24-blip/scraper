const test = require('node:test');
const assert = require('node:assert/strict');
const axios = require('axios');
const { createCommentsLookup } = require('./instagram-comments');
const { createSearchLookup } = require('./instagram-search');
const { createTaggedPostsLookup } = require('./instagram-tagged-posts');

test('Instagram managed search, tagged posts and replies validate identity, preserve cursors and charge only once', async t => {
    const original = process.env.GETANYAPI_KEY;
    process.env.GETANYAPI_KEY = 'fixture';
    t.after(() => {
        if (original === undefined) delete process.env.GETANYAPI_KEY;
        else process.env.GETANYAPI_KEY = original;
    });
    const userId = '10000000000000001', handle = 'example';
    const comment = { id: '123', createdUtc: 1700000000, author: 'author', text: 'Hello', replies: 1 };
    const fixtures = {
        search: { items: [{ id: userId, handle }] },
        basic_profile: { userId, handle },
        tagged_posts: { posts: [{ url: 'https://www.instagram.com/p/Example1/', id: '111', author: 'another' }],
            nextCursor: 'opaque' },
        post_comments: { comments: [comment, { ...comment, id: '124', replies: 0 }], nextCursor: null },
        comment_replies: { comments: [{ ...comment, id: '125', text: 'Reply' }], nextCursor: 'more' }
    };
    const calls = [], charges = [];
    const debit = n => charges.push(n);
    t.mock.method(axios, 'post', async (url, body) => {
        const name = url.split('.').pop();
        calls.push([name, body]);
        return { data: { output: { found: true, data: fixtures[name] } } };
    });
    const search = createSearchLookup({ remember: () => {}, notify: () => {} });
    assert.equal((await search({ query: handle }, debit, 1)).data.users[0].username, handle);
    const tagged = createTaggedPostsLookup();
    const result = await tagged({ userId }, debit, 1);
    assert.equal(result.posts[0].code, 'Example1');
    assert.equal(result.cursor, 'opaque');
    assert.deepEqual(calls[1], ['basic_profile', { userId }]);
    assert.deepEqual(calls[2], ['tagged_posts', { handle }]);
    const params = { shortcode: 'Example1', includeReplies: true };
    const comments = createCommentsLookup({ notify: () => {} });
    await assert.rejects(comments(params, assert.fail, 14), { statusCode: 403 });
    const page = await comments(params, debit, 15);
    assert.equal(page.comments[0].replies[0].text, 'Reply');
    assert.equal(page.comments[0].replies_cursor, 'more');
    assert.deepEqual(page.comments[1].replies, []);
    assert.deepEqual(calls.slice(3).map(a => a[0]), ['post_comments', 'comment_replies']);
    assert.deepEqual(charges, [1, 1, 15]);
    fixtures.basic_profile.userId = '42';
    await assert.rejects(tagged({ userId }, assert.fail, 1));
    assert.equal(calls.at(-1)[0], 'basic_profile');
});
