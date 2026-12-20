const axios = require('axios');
const { agentFor, backupSettings } = require('./instagram-basic-profile');
const { createEmbedReader, createMediaLookup } = require('./instagram-media');
const { createQueue, ProfileBusyError } = require('./instagram-capacity');
const { transcribeVideoBuffer } = require('./transcription');
const { notifyProfileFailure } = require('../utils/notifier');

// Bound memory separately from the shared Instagram queue on the B1 instance.
const runVideo = createQueue(1, 2, 10000);

async function downloadVideo(source, proxy) {
    const url = new URL(source);
    if (url.protocol !== 'https:' || url.port || url.username || url.password ||
        !/\.(cdninstagram\.com|fbcdn\.net)$/.test(url.hostname)) throw Error('Invalid media URL');
    const response = await axios.get(url.href, {
        httpsAgent: agentFor(proxy), proxy: false, maxRedirects: 0,
        responseType: 'arraybuffer', maxContentLength: 24 * 1024 * 1024,
        signal: AbortSignal.timeout(30000)
    });
    if (response.status !== 200 || !response.headers['content-type']?.startsWith('video/mp4') ||
        response.data.toString('ascii', 4, 8) !== 'ftyp') throw Error('Invalid video');
    return response.data;
}

async function scrapeCreators({ shortcode, cache_max_age }) {
    const key = process.env.SCRAPE_CREATORS_API_KEY;
    if (!key) throw Error('Transcript fallback unavailable');
    const url = new URL('https://api.scrapecreators.com/v2/instagram/media/transcript');
    url.searchParams.set('url', 'https://www.instagram.com/p/' + shortcode + '/');
    if (cache_max_age) url.searchParams.set('cache_max_age', cache_max_age);
    const response = await fetch(url, {
        headers: { 'x-api-key': key, Accept: 'application/json' },
        signal: AbortSignal.timeout(35000)
    });
    if (!response.ok) {
        const error = Error('Transcript provider unavailable');
        error.statusCode = [401, 403].includes(response.status) ? 502 : response.status;
        throw error;
    }
    const payload = await response.json();
    if (payload?.success !== true) throw Error('Transcript lookup failed');
    return payload;
}

function speech(text) {
    return typeof text === 'string' && text.trim() && !/^\s*\[(music|silence)\]\s*$/i.test(text);
}

function createTranscriptLookup({ download = downloadVideo, fallback = scrapeCreators,
    transcribe = process.env.OPENAI_API_KEY ? transcribeVideoBuffer : null,
    notify = notifyProfileFailure, runLookup, ...options } = {}) {
    const read = createEmbedReader({
        ...options,
        notify: event => notify({ ...event, transcript: true, errorMsg: 'Video retrieval failed. Trying fallback.' }),
        async prepare({ xdt_shortcode_media: media }, proxy) {
            if (media.edge_sidecar_to_children) {
                const videos = media.edge_sidecar_to_children.edges.filter(edge => edge.node.is_video);
                return videos.length ? { ids: videos.map(edge => edge.node.id) } : { image: true };
            }
            if (!media.is_video) return { image: true };
            if (!(media.video_duration > 0 && media.video_duration <= 120)) return { id: media.id };
            return { id: media.id, buffer: await download(media.video_url, proxy) };
        }
    });

    return createMediaLookup(async params => {
        const { shortcode } = params;
        const video = transcribe && await runVideo(async () => {
            const source = await read(params);
            if (!source?.buffer) return source;
            try {
                const text = await transcribe(source.buffer);
                if (speech(text)) return { id: source.id, text };
            } catch (error) {
                if (error instanceof ProfileBusyError) throw error;
            }
            notify({ transcript: true, stage: 'Whisper', shortcode, statusCode: 'Transcription failed',
                errorMsg: 'No usable speech transcript. Trying fallback.' });
            return { id: source.id };
        });
        if (video?.image) throw Object.assign(Error('No video'), { statusCode: 422 });
        const result = video?.text ? { transcripts: [video] } : await fallback(params);
        const rows = result?.transcripts;
        if (!Array.isArray(rows) || !rows.length || (video?.ids && rows.length !== video.ids.length)) {
            throw Error('Missing transcript');
        }
        const ids = new Set();
        const transcripts = rows.map(row => {
            if (typeof row?.id !== 'string' || !/^\d+$/.test(row.id) || ids.has(row.id) ||
                (video?.id && row.id !== video.id) || (video?.ids && !video.ids.includes(row.id)) ||
                !speech(row.text)) throw Error('Invalid transcript');
            ids.add(row.id);
            return { id: row.id, type: 'video', transcript: row.text.trim() };
        });
        return { data: { shortcode, transcripts }, cached: result.cached, credits_charged: result.credits_charged };
    }, runLookup);
}

module.exports = { createTranscriptLookup, downloadVideo,
    getTranscript: createTranscriptLookup(backupSettings(process.env)) };
