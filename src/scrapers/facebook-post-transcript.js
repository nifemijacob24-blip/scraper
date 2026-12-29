const axios = require('axios');
const cheerio = require('cheerio');
const { agentFor } = require('../services/instagram-basic-profile');
const { results, documentFor, validate, result } = require('./facebook-public');

function captionLink(html, videoId) {
    for (const { data } of results(html)) {
        const video = data.video;
        if (!videoId || video?.id !== videoId) continue;
        const story = video.creation_story || video.story;
        if (story?.privacy_scope?.description === 'Private') throw Object.assign(Error('Unavailable'), { statusCode: 404 });
        const media = story?.short_form_video_context?.playback_video || story?.attachments?.[0]?.media;
        if (media?.id !== videoId || !media.captions_url) continue;
        const link = new URL(media.captions_url);
        if (link.protocol !== 'https:' || link.username || link.password || link.port ||
            !link.hostname.endsWith('.fbcdn.net')) throw Error('Unexpected caption host');
        return link.href;
    }
    throw Error('Missing caption track');
}

function captionText(source) {
    const cues = [];
    for (const part of source.replace(/\r/g, '').split(/\n\s*\n/)) {
        const lines = part.trim().split('\n');
        const index = lines.findIndex(line => /^(?:\d+:)?\d\d:\d\d[.,]\d{3}\s+-->\s+(?:\d+:)?\d\d:\d\d[.,]\d{3}/.test(line));
        if (index < 0) continue;
        cues.push(lines.slice(index + 1).join(' ').trim());
    }
    return cheerio.load(cues.join('\n'), {}, false).root().text().trim();
}

async function readTranscript(target, proxy) {
    const signal = AbortSignal.timeout(9500);
    const path = new URL(target.url).pathname;
    const url = path.includes('/videos/') && !path.startsWith('/videos/') ? target.url + '/' :
        'https://www.facebook.com/reel/' + target.videoId;
    const track = captionLink(await documentFor(url, proxy, signal), target.videoId);
    const { data } = await axios.get(track, { httpsAgent: agentFor(proxy), proxy: false, signal,
        maxRedirects: 0, responseType: 'text', maxContentLength: 1024 * 1024 });
    return { transcript: captionText(data) };
}

function normalize(raw, target, direct = false) {
    validate(raw, direct);
    if (typeof raw.transcript !== 'string' || !raw.transcript.trim() || /^\s*<(?:html|!doctype)/i.test(raw.transcript)) {
        throw Error('Missing transcript');
    }
    return result(raw, { url: target.url, transcript: raw.transcript,
        cached: !direct && (raw.cached === true || raw.cached_at != null), cached_at: direct ? null : raw.cached_at ?? null }, direct);
}

module.exports = { captionLink, captionText, readTranscript, normalize };
