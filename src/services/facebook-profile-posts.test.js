const test = require('node:test');
const assert = require('node:assert/strict');
const { checks, url, charge, options, proxies, documentOf } = require('./facebook-profile-checks');
const { parsePosts, normalize } = require('../scrapers/facebook-profile-posts');
const { profileTarget } = require('../facebook/profile');
const { createLookup } = require('./facebook-profile');
const post = id => ({ id, text: 'News', url: url + '/posts/' + id, publishTime: 1700000000 });
const sample = { success: true, posts: [post('123')], cursor: 'next+1=' };
checks('profilePosts', { url }, sample, [{ pageId: '12x' }, { url, cursor: ' ' }]);

test('timeline cursor advances from the first public story and preserves numeric pageId', async () => {
    const user = { id: '1234567890123456789', url, name: 'Page' };
    const node = { __typename: 'Story', post_id: '123', permalink_url: post('123').url,
        actors: [user], creation_time: 1700000000, message: { text: 'News' } };
    const html = documentOf({ data: { user: { profile_header_renderer: { user } } } },
        { data: { user: { id: user.id, timeline_list_feed_units: { edges: [{ node }] } } } },
        { path: ['user', 'timeline_list_feed_units'], data: { page_info: { has_next_page: true, end_cursor: sample.cursor } } });
    const target = profileTarget({ pageId: user.id, handle: 'ignored' }, 'profilePosts');
    assert.throws(() => parsePosts(html, { pageId: '345' }));
    assert.throws(() => parsePosts(html.replace('page_info', 'other'), target));
    let reads = 0;
    const lookup = createLookup('profilePosts', { ...options, env: proxies, read: async q => {
        reads++;
        return parsePosts(html, q);
    }, fetchPage: async q => {
        assert.equal(q.pageId, user.id);
        assert.equal(q.cursor, sample.cursor);
        return { success: true, posts: [post('456')] };
    } });
    const first = (await lookup(target, charge, 1)).data;
    assert.equal(first.posts[0].stats.comments, null);
    assert.deepEqual(first.target, { page_id: user.id });
    const next = { ...target, cursor: first.cursor };
    const second = (await lookup(next, charge, 1)).data;
    assert.deepEqual([first.posts[0].id, second.posts[0].id], ['123', '456']);
    assert.equal(second.has_more, false);
    assert.equal(reads, 1);
    assert.throws(() => normalize(sample, next));
    assert.throws(() => normalize({ ...sample, posts: [post('1'), post('1')] }, target));
});
