const test = require('node:test');
const assert = require('node:assert/strict');
const { notifyProfileFailure } = require('./notifier');
const { createLookup } = require('../services/instagram-basic-profile');

test('Discord receives safe, grouped alerts even when fallback succeeds', async t => {
    const original = process.env.DISCORD_WEBHOOK_URL;
    const legacy = process.env.WEBHOOK_URL;
    t.after(() => {
        for (const [key, value] of Object.entries({ DISCORD_WEBHOOK_URL: original, WEBHOOK_URL: legacy })) {
            if (value === undefined) delete process.env[key];
            else process.env[key] = value;
        }
    });
    process.env.DISCORD_WEBHOOK_URL = 'https://discord.com/api/webhooks/fixture/test';
    const posts = [];
    t.mock.method(global, 'fetch', async (url, options) => {
        posts.push({ url, body: JSON.parse(options.body), method: options.method });
        return { ok: true, status: 204 };
    });
    const lookup = createLookup(async () => {
        throw Object.assign(new Error('private proxy details'), { response: { status: 522 } });
    }, async id => ({ pk: id, username: 'test', credits_charged: 1 }), assert.fail,
    { onFailure: notifyProfileFailure });
    for (const id of ['123', '456']) {
        assert.equal((await lookup(id, '1d')).pk, id);
    }
    assert.equal(posts.length, 1);
    assert.equal(posts[0].method, 'POST');
    assert.equal(posts[0].url, process.env.DISCORD_WEBHOOK_URL);
    assert.match(posts[0].body.embeds[0].title, /Decodo/);
    assert.match(JSON.stringify(posts[0].body), /522/);
    assert.doesNotMatch(JSON.stringify(posts[0].body), /private proxy details/);

    delete process.env.DISCORD_WEBHOOK_URL;
    process.env.WEBHOOK_URL = 'https://discord.com/api/webhooks/fixture/legacy';
    for (const stage of ['Queue', 'Endpoint']) {
        assert.equal(await notifyProfileFailure({ stage, statusCode: 503, userId: '456', errorMsg: 'Test' }), true);
        assert.equal(posts.at(-1).url, process.env.WEBHOOK_URL);
        assert.ok(posts.at(-1).body.embeds[0].title.includes(stage));
    }
    assert.equal(posts.length, 3);

    // A basic-profile incident must not suppress the full-profile alert.
    const failure = { stage: 'Decodo', handle: 'example', statusCode: 522, errorMsg: 'Timeout' };
    assert.equal(await notifyProfileFailure(failure), true);
    await notifyProfileFailure(failure);
    assert.equal(posts.length, 4);
    const full = posts.at(-1).body.embeds[0];
    assert.match(full.title, /\/v1\/instagram\/profile$/);
    assert.match(full.fields[2].value, /example/);
    assert.equal(await notifyProfileFailure({ ...failure, posts: true }), true);
    assert.match(posts.at(-1).body.embeds[0].title, /\/v1\/instagram\/user\/posts$/);
    assert.equal(await notifyProfileFailure({ ...failure, highlights: true }), true);
    assert.match(posts.at(-1).body.embeds[0].title, /\/v1\/instagram\/user\/highlights$/);
    assert.equal(await notifyProfileFailure({ ...failure, shortcode: 'Post_123' }), true);
    assert.match(posts.at(-1).body.embeds[0].title, /\/v1\/instagram\/post$/);
    assert.match(posts.at(-1).body.embeds[0].fields[2].value, /Post_123/);
    assert.equal(await notifyProfileFailure({ ...failure, shortcode: 'Post_123', transcript: true }), true);
    assert.match(posts.at(-1).body.embeds[0].title, /\/v1\/instagram\/transcript$/);
    const comments = { ...failure, shortcode: 'Post_123', comments: true, cursor: 'private-cursor' };
    assert.equal(await notifyProfileFailure(comments), true);
    assert.equal(await notifyProfileFailure(comments), undefined);
    assert.match(posts.at(-1).body.embeds[0].title, /\/v1\/instagram\/post\/comments$/);
    assert.doesNotMatch(JSON.stringify(posts.at(-1).body), /private-cursor/);
    assert.equal(await notifyProfileFailure({ ...failure, search: true }), true);
    assert.match(posts.at(-1).body.embeds[0].title, /\/v1\/instagram\/search$/);
    assert.doesNotMatch(JSON.stringify(posts.at(-1).body), /example/);
    const tagged = { stage: 'Endpoint', taggedPosts: true, userId: '123', statusCode: 502,
        errorMsg: 'Tagged posts unavailable.', cursor: 'private-cursor' };
    assert.equal(await notifyProfileFailure(tagged), true);
    assert.equal(await notifyProfileFailure(tagged), undefined);
    assert.match(posts.at(-1).body.embeds[0].title, /\/v1\/instagram\/user\/tagged-posts$/);
    assert.doesNotMatch(JSON.stringify(posts.at(-1).body), /private-cursor/);
});
