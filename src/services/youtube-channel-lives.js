const { readLives, normalizeLives } = require('../scrapers/youtube-channel-lives');
const { createChannelLookup, managedChannelFeed } = require('./youtube-channel');
const { encodeCursor } = require('./youtube-cursor');

function managedLives(target, age, key) {
    return managedChannelFeed('lives', target, key);
}

function normalize(raw, target, managed) {
    const page = normalizeLives(raw, target, managed);
    return { lives: page.lives, continuationToken: encodeCursor(target, managed, page, page.lives) };
}

function createLivesLookup(options) {
    return createChannelLookup({ read: readLives, fallback: managedLives, ...options,
        feed: { lives: true, normalize } });
}

module.exports = { createLivesLookup, getLives: createLivesLookup() };
