const { readPlaylists, normalizePage } = require('../scrapers/youtube-channel-playlists');
const { createChannelLookup, managedChannelFeed } = require('./youtube-channel');
const { encodeCursor } = require('./youtube-cursor');

function managedPlaylists(target, age, key) {
    return managedChannelFeed('playlists', target, key);
}

function normalize(raw, target, managed) {
    const page = normalizePage(raw, target, managed);
    return { playlists: page.playlists, continuationToken: encodeCursor(target, managed, page, page.playlists) };
}

function createPlaylistsLookup(options) {
    return createChannelLookup({ read: readPlaylists, fallback: managedPlaylists, ...options,
        feed: { playlists: true, normalize } });
}

module.exports = { createPlaylistsLookup, getPlaylists: createPlaylistsLookup() };
