const axios = require('axios');
const { readTranscript, normalizeTranscript } = require('../scrapers/youtube-transcript');
const { createChannelLookup } = require('./youtube-channel');

async function managedTranscript(target, age, key) {
    const params = { url: target.short ? 'https://www.youtube.com/shorts/' + target.id : target.url,
        language: target.language };
    if (age) params.cache_max_age = age;
    const { data } = await axios.get('https://api.scrapecreators.com/v1/youtube/video/transcript', {
        params, headers: { 'x-api-key': key, Accept: 'application/json' },
        signal: AbortSignal.timeout(35000), maxRedirects: 0, maxContentLength: 2 * 1024 * 1024
    });
    return data;
}

function createTranscriptLookup(options) {
    const lookup = createChannelLookup({ read: readTranscript, fallback: managedTranscript, ...options,
        feed: { transcript: true, normalize: normalizeTranscript } });
    return (target, age, user, charge, method) => {
        const kind = target.short ? 'short' : 'video';
        const path = JSON.stringify([kind, target.id, target.language]);
        return lookup({ ...target, kind, path }, age, user, charge, method);
    };
}

module.exports = { createTranscriptLookup, getTranscript: createTranscriptLookup() };
