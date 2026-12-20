const { readShorts, normalizeShorts } = require('../scrapers/youtube-channel-shorts');
const { createChannelLookup, managedChannelFeed } = require('./youtube-channel');
const { encodeCursor } = require('./youtube-cursor');

function managedShorts(target, age, key) {
    return managedChannelFeed('shorts', target, key);
}

function normalize(raw, target, managed) {
    const page = normalizeShorts(raw, target, managed);
    return { shorts: page.shorts, continuationToken: encodeCursor(target, managed, page, page.shorts) };
}

function createShortsLookup(options) {
    return createChannelLookup({ read: readShorts, fallback: managedShorts, ...options,
        feed: { shorts: true, normalize } });
}

module.exports = { createShortsLookup, getShorts: createShortsLookup() };
