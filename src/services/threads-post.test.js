const test = require('node:test');
const assert = require('node:assert/strict');
const { targetFor } = require('../threads/routes');
const { normalize } = require('../scrapers/threads');
const { check } = require('./threads-checks');

check('post');

test('GET /v1/threads/post matches post and replies by ID, isolates trim and rejects unrelated hosts', async () => {
    const { post, url, env } = require('./threads-checks');
    const { extract } = require('../scrapers/threads-public');
    const { createThreadsLookup } = require('./threads');
    const target = targetFor('post', { url: url.replace('.com', '.net') + '?tracking=x', cache_max_age: '1d' });
    assert.equal(target.url, url);
    assert.throws(() => targetFor('post', { url: url.replace('.com', '.com.evil.test') }));
    const results = [{ media: post }, { media: { id: 'wrong', text_post_app_info: { direct_replies: { edges: [] } } } }];
    assert.equal(extract('post', results, target), undefined);
    results[1].media.id = post.id;
    const payload = extract('post', results, target);
    assert.throws(() => normalize('post', payload, { url: url.replace('@threads', '@other') }, true));
    const lookup = createThreadsLookup('post', { env, notify: () => {}, fetchPage: async () => ({ success: true, ...payload }) });
    await lookup(target, () => {}, 1);
    const trimmed = await lookup({ ...target, trim: 'true' }, () => {}, 1);
    assert.equal(trimmed.credits_charged, 1);
    assert.equal(trimmed.data.post.media_type, undefined);
    assert.equal((await lookup(target, assert.fail, 1)).data.post.media_type, 1);
});
