const axios = require('axios');
const { createChannelLookup } = require('./youtube-channel');
const { expired } = require('./youtube-cursor');
const { readComments, normalizeComments, disabled } = require('../scrapers/youtube-video-comments');

async function managedComments(target, age, key) {
    const params = { url: target.short ? 'https://www.youtube.com/shorts/' + target.id : target.url, order: target.sort };
    if (target.cursor) params.continuationToken = target.cursor.token;
    const { data, status } = await axios.get('https://api.scrapecreators.com/v1/youtube/video/comments', {
        params, headers: { 'x-api-key': key, Accept: 'application/json' },
        signal: AbortSignal.timeout(35000), maxRedirects: 0, maxContentLength: 2 * 1024 * 1024,
        validateStatus: code => [200, 403].includes(code) || (target.cursor && [400, 422].includes(code))
    });
    if (status === 400 || status === 422) expired();
    if ((data?.success === false || status === 403) && /comments (?:are |have been )?(?:disabled|turned off)/i.test(data?.error)) disabled();
    if (status === 403) throw Object.assign(Error('Provider rejected request'), { response: { status } });
    return data;
}

function createCommentsLookup(options) {
    return createChannelLookup({ read: readComments, fallback: managedComments, ...options,
        feed: { comments: true, normalize: normalizeComments } });
}

module.exports = { createCommentsLookup, getComments: createCommentsLookup() };
