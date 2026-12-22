const axios = require('axios');
const cheerio = require('cheerio');
const { agentFor } = require('../services/instagram-basic-profile');
const { videoTarget } = require('../tiktok/video-url');

function languageOf(track) {
    const code = track?.LanguageCodeName || track?.LanguageCode;
    if (typeof code !== 'string' || !code) return;
    try { return new Intl.Locale(code.replace(/_/g, '-')).language; }
    catch { return; }
}

function videoItem(html, id) {
    const source = cheerio.load(html)('#__UNIVERSAL_DATA_FOR_REHYDRATION__').text();
    const item = JSON.parse(source).__DEFAULT_SCOPE__?.['webapp.video-detail']?.itemInfo?.itemStruct;
    if (!id || item?.id !== id) throw Error('Missing video');
    if (item.privateItem || item.secret) throw Object.assign(Error('Unavailable'), { statusCode: 404 });
    return item;
}

function captionUrl(html, { id, language }) {
    return trackUrl(videoItem(html, id), language);
}

function trackUrl(item, language) {
    const tracks = item.video?.subtitleInfos;
    if (!Array.isArray(tracks)) throw Error('Missing subtitles');
    const track = tracks.find(t => /^webvtt$/i.test(t?.Format) && (!language || languageOf(t) === language));
    if (!track?.Url) throw Error('Missing caption language');
    const link = new URL(track.Url);
    if (link.protocol !== 'https:' || link.port || link.username || link.password ||
        !/\.(?:tiktok\.com|tiktokcdn(?:-us|-eu)?\.com|tiktokv\.com)$/.test(link.hostname)) {
        throw Error('Unexpected caption URL');
    }
    return link.href;
}

async function readTranscript(target, proxy) {
    const { url, id } = videoTarget(target.url);
    if (!id || id !== target.id) throw Error('Invalid video');
    const options = { httpsAgent: agentFor(proxy), proxy: false, maxRedirects: 0,
        responseType: 'text', signal: AbortSignal.timeout(9600) };
    const { data: html } = await axios.get(url, { ...options, maxContentLength: 3 * 1024 * 1024 });
    const link = captionUrl(html, target);
    const { data: transcript } = await axios.get(link, { ...options, maxContentLength: 1024 * 1024 });
    return { id, url, transcript };
}

function normalize(raw, target, direct = false) {
    if (!raw || (!direct && (raw.success !== true || raw.error))) throw Error('Invalid response');
    const { id, url, transcript } = raw;
    if (typeof id !== 'string' || !/^[1-9]\d{0,19}$/.test(id) || (target.id && id !== target.id) ||
        videoTarget(url).id !== id) throw Error('Mismatched video');
    if (!direct && (transcript === '' || transcript === null)) {
        throw Object.assign(Error('Transcript unavailable'), { statusCode: 404 });
    }
    if (typeof transcript !== 'string' || !transcript.trim() || /^\s*</.test(transcript)) throw Error('Invalid transcript');
    const vtt = transcript.trimStart();
    if (direct || target.use_ai_as_fallback !== 'true' || vtt.startsWith('WEBVTT')) {
        if (!/^WEBVTT(?:[ \t]|\r?\n)/.test(vtt) ||
            !/^(?:\d+:)?\d\d:\d\d\.\d{3}\s+-->\s+(?:\d+:)?\d\d:\d\d\.\d{3}[^\r\n]*\r?\n[^\r\n]*\S/m.test(vtt)) {
            throw Error('Invalid captions');
        }
    }
    return { data: { id, url, transcript }, cached: !direct && (raw.cached === true || raw.cached_at != null),
        credits_charged: direct ? 1 : raw.credits_charged };
}

module.exports = { readTranscript, normalize, captionUrl, videoItem, trackUrl };
