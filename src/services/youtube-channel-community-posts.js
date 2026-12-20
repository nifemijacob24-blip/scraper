const { readCommunityPosts, normalizePosts } = require('../scrapers/youtube-channel-community-posts');
const { createChannelLookup, managedChannelFeed } = require('./youtube-channel');
const { encodeCursor } = require('./youtube-cursor');

function managedPosts(target, age, key) {
    return managedChannelFeed('community-posts', target, key);
}

function normalize(raw, target, managed) {
    const page = normalizePosts(raw, target, managed);
    return { posts: page.posts, continuationToken: encodeCursor(target, managed, page, page.posts) };
}

function createCommunityPostsLookup(options) {
    return createChannelLookup({ read: readCommunityPosts, fallback: managedPosts, ...options, feed: { posts: true, normalize } });
}

module.exports = { createCommunityPostsLookup, getCommunityPosts: createCommunityPostsLookup() };
