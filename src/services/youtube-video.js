const axios = require('axios');
const { readVideo, normalizeVideo, missingVideo } = require('../scrapers/youtube-video');
const { createChannelLookup } = require('./youtube-channel');

async function managedVideo(target, age, key) {
    const params = { url: target.short ? 'https://www.youtube.com/shorts/' + target.id : target.url,
        language: target.language };
    if (age) params.cache_max_age = age;
    const { data } = await axios.get('https://api.scrapecreators.com/v1/youtube/video', {
        params, headers: { 'x-api-key': key, Accept: 'application/json' },
        signal: AbortSignal.timeout(9500), maxRedirects: 0, maxContentLength: 2 * 1024 * 1024
    }).catch(error => {
        if (error.response?.status === 500 && error.response.data?.success === false &&
            missingVideo(error.response.data.message)) throw Object.assign(Error('Video unavailable'), { statusCode: 404 });
        throw error;
    });
    if (data?.success === false && missingVideo(data.message)) throw Object.assign(Error('Video unavailable'), { statusCode: 404 });
    return data;
}

function createVideoLookup(options) {
    const lookup = createChannelLookup({ read: readVideo, fallback: managedVideo, ...options,
        feed: { video: true, normalize: normalizeVideo } });
    return (target, age, user, charge, method) => {
        const kind = target.short ? 'short' : 'video';
        const path = JSON.stringify([kind, target.id, target.language]);
        return lookup({ ...target, kind, path }, age, user, charge, method);
    };
}

module.exports = { createVideoLookup, getVideo: createVideoLookup() };
