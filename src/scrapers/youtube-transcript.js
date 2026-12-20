const axios = require('axios');
const { publicOptions } = require('./youtube');
const { readPanel } = require('./youtube-transcript-panel');
const { embedded, watchHtml, parseVideoUrl } = require('./youtube-video');

function invalid() { throw Error('Invalid transcript'); }
function missing() { throw Object.assign(Error('Transcript unavailable'), { statusCode: 404 }); }

function captionLanguage(value) {
    if (value === undefined) return;
    if (typeof value !== 'string' || !/^[a-z]{2,3}(?:-[a-z]{4})?(?:-[a-z]{2}|-\d{3})?$/i.test(value)) return null;
    try { return Intl.getCanonicalLocales(value)[0]; } catch { return null; }
}

function selectTrack(tracks, language) {
    if (!Array.isArray(tracks) || !tracks.length) invalid();
    if (tracks.some(t => !captionLanguage(t?.languageCode))) invalid();
    if (!language) return tracks[0];
    const exact = tracks.filter(t => captionLanguage(t.languageCode) === language);
    const candidates = exact.length || language.includes('-') ? exact :
        tracks.filter(t => captionLanguage(t.languageCode).split('-')[0] === language);
    if (!candidates.length) missing();
    return candidates.find(t => t.kind !== 'asr') || candidates[0];
}

async function readTranscript(target, proxy) {
    const options = publicOptions(proxy);
    const html = await watchHtml({ ...target, language: 'en' }, options);
    if (typeof html !== 'string' || /<title[^>]*>\s*(?:before you continue|sign in|unusual traffic|sorry|challenge)/i.test(html)) invalid();
    const player = embedded(html, 'ytInitialPlayerResponse');
    const status = player?.playabilityStatus;
    const details = player?.videoDetails;
    if (details?.videoId && details.videoId !== target.id) invalid();
    if (details?.isPrivate || /private video|video (?:has been removed|is private)|confirm your age|members.only/i.test(status?.reason) ||
        (status?.status === 'ERROR' && /^video unavailable[.!]?$/i.test(status.reason))) missing();

    // Playback and the public description are separate. Never fetch any
    // player resources unless the player explicitly supplies playable tracks.
    const tracks = player?.captions?.playerCaptionsTracklistRenderer?.captionTracks;
    if (status?.status === 'OK' && details?.videoId === target.id && tracks?.length) {
        try { return await timedText(tracks, target, options); }
        catch (error) {
            if (options.signal.aborted || error.statusCode === 404 || !html.includes('videoDescriptionTranscriptSectionRenderer')) throw error;
        }
    }
    return readPanel(html, target, options);
}

async function timedText(tracks, target, options) {
    const track = selectTrack(tracks, target.language);
    const url = new URL(track.baseUrl);
    if (url.origin !== 'https://www.youtube.com' || url.username || url.password ||
        url.pathname !== '/api/timedtext' || url.searchParams.getAll('v').length !== 1 ||
        url.searchParams.get('v') !== target.id || url.searchParams.has('tlang') ||
        url.searchParams.get('lang')?.toLowerCase() !== track.languageCode.toLowerCase()) invalid();
    url.searchParams.set('fmt', 'json3');
    const { data } = await axios.get(url.href, { ...options, maxContentLength: 2 * 1024 * 1024 });
    if (!Array.isArray(data?.events)) invalid();
    const transcript = [];
    for (const event of data.events) {
        if (!event.segs && event.id != null) continue;
        if (!Array.isArray(event.segs)) invalid();
        const text = event.segs.map(s => typeof s.utf8 === 'string' ? s.utf8 : invalid()).join('').trim();
        if (!text) continue;
        if (!Number.isSafeInteger(event.tStartMs) || !Number.isSafeInteger(event.dDurationMs)) invalid();
        transcript.push({ text, startMs: event.tStartMs, endMs: event.tStartMs + event.dDurationMs });
    }
    return { videoId: target.id, type: target.short ? 'short' : 'video', captionTracks: tracks,
        language: new Intl.DisplayNames('en', { type: 'language' }).of(track.languageCode), transcript };
}

function clock(ms) {
    const seconds = Math.floor(ms / 1000);
    const pad = n => String(n).padStart(2, '0');
    const minutes = Math.floor(seconds / 60);
    return (minutes >= 60 ? Math.floor(minutes / 60) + ':' + pad(minutes % 60) : minutes) + ':' + pad(seconds % 60);
}

function millis(value) {
    if (!['number', 'string'].includes(typeof value) || !/^\d{1,15}$/.test(value)) invalid();
    return Number(value);
}

// Preserve advertised language metadata without forwarding temporary URLs.
function publicTracks(tracks) {
    if (!Array.isArray(tracks)) return [];
    return tracks.flatMap(track => {
        const languageCode = captionLanguage(track?.languageCode);
        if (!languageCode) return [];
        const name = new Intl.DisplayNames('en', { type: 'language' }).of(languageCode);
        return [{ languageCode, name: { simpleText: name }, ...(track.kind === 'asr' && { kind: 'asr' }) }];
    });
}

function normalizeTranscript(raw, target, managed) {
    if (managed && raw?.success === false && /not available|no transcript available/i.test(raw.error)) missing();
    if (!raw || (managed && raw.success !== true) || raw.error || (raw.videoId != null && raw.videoId !== target.id) ||
        (raw.url != null && parseVideoUrl(raw.url)?.id !== target.id)) invalid();
    if (managed && raw.transcript === null) missing();
    if (raw.videoId !== target.id || !Array.isArray(raw.transcript) || !raw.transcript.length ||
        !['video', 'short'].includes(raw.type) || typeof raw.language !== 'string' ||
        !/^[\p{L}\p{M} ()'.,-]{1,100}$/u.test(raw.language) || !raw.language.trim()) invalid();
    let last = -1;
    const transcript = raw.transcript.map(segment => {
        const start = millis(segment.startMs), end = millis(segment.endMs);
        if (start < last || end <= start || typeof segment.text !== 'string' || !segment.text.trim()) invalid();
        last = start;
        return { text: segment.text.trim(), startMs: String(start), endMs: String(end), startTimeText: clock(start) };
    });
    return { videoId: target.id, type: raw.type, language: raw.language,
        url: raw.type === 'short' ? 'https://www.youtube.com/shorts/' + target.id : target.url,
        captionTracks: publicTracks(raw.captionTracks), transcript,
        transcript_only_text: managed && typeof raw.transcript_only_text === 'string' && raw.transcript_only_text.trim()
            ? raw.transcript_only_text : transcript.map(s => s.text).join(' ') };
}

module.exports = { captionLanguage, readTranscript, normalizeTranscript };
