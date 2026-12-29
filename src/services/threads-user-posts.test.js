const test = require('node:test');
const assert = require('node:assert/strict');
const { targetFor } = require('../threads/routes');
const { normalize } = require('../scrapers/threads');
const { check } = require('./threads-checks');

check('posts');

test('GET /v1/threads/user/posts validates author, private profiles and trim', () => {
    const { post, user } = require('./threads-checks');
    const { extract } = require('../scrapers/threads-public');
    const target = targetFor('posts', { handle: 'threads', trim: 'true' });
    const mediaData = { edges: [{ node: { thread_items: [{ post }] } }] };
    const raw = extract('posts', [{ user }, { mediaData }], target);
    const result = normalize('posts', raw, target, true);
    assert.equal(result.data.posts[0].media_type, undefined);
    assert.equal(result.data.posts[0].id, post.id);
    assert.throws(() => extract('posts', [{ user: { ...user, text_post_app_is_private: true } }], target), { statusCode: 404 });
    assert.throws(() => normalize('posts', raw, { handle: 'other' }, true));
    assert.throws(() => targetFor('posts', { handle: 'threads', trim: 'yes' }));
});
