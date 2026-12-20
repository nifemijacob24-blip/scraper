const axios = require('axios');
const { createChannelLookup } = require('./youtube-channel');
const { readVideos, managedVideos, expired, video } = require('../scrapers/youtube-channel-videos');
const { decodeCursor, encodeCursor } = require('./youtube-cursor');

function normalize(raw, target, managed) {
    const page = managed ? managedVideos(raw, target) : raw;
    const videos = page.videos.map(row => video(row));
    return { videos, found: true, continuationToken: encodeCursor(target, managed, page, videos) };
}

async function getAnyVideos(target, age, key) {
    const input = { [target.kind]: target.value, sort: target.sort };
    if (target.cursor) input.cursor = target.cursor.token;
    const { data, status } = await axios.post('https://api.getanyapi.com/v1/run/youtube.channel_videos', input, {
        headers: { Authorization: 'Bearer ' + key }, signal: AbortSignal.timeout(20000),
        maxContentLength: 1024 * 1024, maxRedirects: 0,
        validateStatus: code => code === 200 || (target.cursor && [400, 422].includes(code))
    });
    if (status !== 200) expired();
    return data;
}

function createVideosLookup(options) {
    return createChannelLookup({ read: readVideos, fallback: getAnyVideos, ...options, feed: { videos: true, normalize } });
}

module.exports = { createVideosLookup, decodeCursor, getVideos: createVideosLookup() };
