const axios = require('axios');
const { publicOptions, find, text, count, parseTarget } = require('./youtube');

const origin = 'https://www.youtube.com';
const idPattern = /^[\w-]{11}$/;
const hosts = new Set(['www.youtube.com', 'youtube.com', 'm.youtube.com', 'music.youtube.com']);
function invalid() { throw Error('Incomplete video'); }
function unavailable() { throw Object.assign(Error('Video unavailable'), { statusCode: 404 }); }

function parseVideoUrl(input) {
    if (typeof input !== 'string' || input.length > 4096) return;
    const value = input.trim();
    if (!/^https?:\/\//i.test(value) || /[\\\s]/.test(value)) return;
    try {
        const url = new URL(value);
        if (url.port || url.username || url.password) return;
        const path = url.pathname.replace(/\/$/, '');
        let id;
        if (url.hostname === 'youtu.be') id = path.slice(1);
        else if (hosts.has(url.hostname)) {
            if (path === '/watch' && url.searchParams.getAll('v').length === 1) id = url.searchParams.get('v');
            else id = path.match(/^\/(?:shorts|live|embed)\/([\w-]{11})$/)?.[1];
        }
        if (id && idPattern.test(id)) return { id, url: origin + '/watch?v=' + id, short: path.startsWith('/shorts/') };
    } catch { /* malformed URL */ }
}

// Watch pages can append more JavaScript after the JSON assignment.
function embedded(html, name) {
    const assignment = new RegExp('(?:\\b(?:var\\s+)?' + name + '|window\\[["\\x27]' + name + '["\\x27]\\])\\s*=\\s*(?=\\{)').exec(html);
    if (!assignment) return;
    const start = assignment.index + assignment[0].length;
    let depth = 0, quoted = false;
    for (let i = start; i < html.length; i++) {
        const c = html[i];
        if (quoted && c === '\\') { i++; continue; }
        if (c === '"') quoted = !quoted;
        if (quoted) continue;
        if (c === '{') depth++;
        if (c === '}' && --depth === 0) return JSON.parse(html.slice(start, i + 1));
    }
    invalid();
}

function image(value) {
    if (typeof value !== 'string') return null;
    try {
        const url = new URL(value);
        if (url.protocol === 'https:' && !url.username && !url.password &&
            /(^|\.)(ytimg\.com|youtube\.com|ggpht\.com|googleusercontent\.com)$/.test(url.hostname)) return url.href;
    } catch { /* optional image */ }
    return null;
}

function channel(raw) {
    const id = raw?.id;
    if (typeof id !== 'string' || !/^UC[\w-]{22}$/.test(id) || !text(raw.title)?.trim()) return null;
    const target = parseTarget({ url: raw.url }) ?? parseTarget({ handle: raw.handle });
    if (target?.kind === 'channelId' && target.value !== id) return null;
    const handle = target?.kind === 'handle' ? target.value.slice(1) : null;
    return { id, title: text(raw.title), handle, url: origin + (handle ? target.path : '/channel/' + id) };
}

function integer(value) {
    if (typeof value === 'string' && /^\d+$/.test(value)) value = Number(value);
    return Number.isSafeInteger(value) && value >= 0 ? value : null;
}

function timestamp(value) {
    return typeof value === 'string' && /^\d{4}-\d\d-\d\dT/.test(value) && Number.isFinite(Date.parse(value)) ? value : null;
}

function duration(ms) {
    const s = Math.floor(ms / 1000);
    return [Math.floor(s / 3600), Math.floor(s / 60) % 60, s % 60].map(n => String(n).padStart(2, '0')).join(':');
}

function recommended(item) {
    const model = item.lockupViewModel;
    if (!model || model.contentType !== 'LOCKUP_CONTENT_TYPE_VIDEO') return;
    const meta = model.metadata?.lockupMetadataViewModel;
    const parts = meta?.metadata?.contentMetadataViewModel?.metadataRows?.flatMap(r => r.metadataParts || []) || [];
    const author = parts.find(p => find(p, 'browseEndpoint')?.browseId?.startsWith('UC'));
    const link = find(author, 'browseEndpoint');
    const view = parts.find(p => /views?$/i.test(p.accessibilityLabel || text(p.text)));
    const age = parts.find(p => /ago$/i.test(p.accessibilityLabel || text(p.text)));
    return { id: model.contentId, title: text(meta?.title), thumbnail: find(model.contentImage, 'sources')?.at(-1)?.url,
        channel: { id: link?.browseId, title: text(author?.text), url: link?.canonicalBaseUrl && origin + link.canonicalBaseUrl },
        viewCountText: text(view?.text), publishedTimeText: age?.accessibilityLabel || text(age?.text),
        lengthText: text(find(model.contentImage, 'thumbnailBadgeViewModel')?.text) };
}

function nextVideo(item) {
    if (typeof item?.id !== 'string' || !idPattern.test(item.id) || !text(item.title)) return;
    const lengthText = text(item.lengthText);
    const seconds = /^(?:\d+:)?\d+:[0-5]\d$/.test(lengthText) ?
        lengthText.split(':').reduce((n, part) => n * 60 + Number(part), 0) : null;
    const publishedTimeText = text(item.publishedTimeText);
    return { id: item.id, title: text(item.title), thumbnail: image(item.thumbnail), channel: channel(item.channel),
        publishedTimeText, publishedTime: timestamp(item.publishedTime), publishDate: timestamp(item.publishDate),
        publishDateText: text(item.publishDateText) ?? publishedTimeText, viewCountText: text(item.viewCountText),
        viewCountInt: integer(item.viewCountInt) ?? count(text(item.viewCountText)), lengthText,
        lengthInSeconds: integer(item.lengthInSeconds) ?? seconds, videoUrl: origin + '/watch?v=' + item.id };
}

function chapters(data) {
    const markers = find(data.playerOverlays, 'markersMap');
    const list = markers?.find(m => m.key === 'DESCRIPTION_CHAPTERS' || m.key === 'AUTO_CHAPTERS')?.value?.chapters;
    return (list ?? []).flatMap(({ chapterRenderer: c }) => {
        const ms = integer(c?.timeRangeStartMillis);
        return ms === null ? [] : [{ title: text(c.title), startTimeSeconds: Math.floor(ms / 1000) }];
    });
}

function missingVideo(reason) {
    return typeof reason === 'string' && /^(?:this )?video (?:is )?(?:unavailable|not found)[.!]?$/i.test(reason.trim());
}

function fromWatch(html, target) {
    if (typeof html !== 'string' || /<title[^>]*>\s*(?:before you continue|sign in|unusual traffic|challenge)/i.test(html)) invalid();
    const player = embedded(html, 'ytInitialPlayerResponse');
    const status = player?.playabilityStatus;
    const details = player?.videoDetails;
    if (details?.videoId && details.videoId !== target.id) invalid();
    if (details?.isPrivate || /private video|video (?:has been removed|is private)|confirm your age/i.test(status?.reason) ||
        (status?.status === 'ERROR' && missingVideo(status.reason))) unavailable();
    if (status?.status !== 'OK' || !details || details.videoId !== target.id) invalid();
    const data = embedded(html, 'ytInitialData');
    const meta = player.microformat?.playerMicroformatRenderer;
    if ([meta?.externalVideoId, data?.currentVideoEndpoint?.watchEndpoint?.videoId].some(id => id && id !== target.id) ||
        (meta?.externalChannelId && meta.externalChannelId !== details.channelId)) invalid();
    const watch = data?.contents?.twoColumnWatchNextResults;
    const main = watch?.results?.results?.contents;
    const info = find(main, 'videoPrimaryInfoRenderer');
    const owner = find(main, 'videoOwnerRenderer');
    const ownerId = owner?.navigationEndpoint?.browseEndpoint?.browseId;
    if (ownerId && ownerId !== details.channelId) invalid();
    const comments = data?.engagementPanels?.find(p =>
        p.engagementPanelSectionListRenderer?.panelIdentifier === 'engagement-panel-comments-section');
    const seconds = integer(details.lengthSeconds);
    const canonical = parseVideoUrl(meta?.canonicalUrl);
    if (canonical && canonical.id !== target.id) invalid();
    const url = meta?.ownerProfileUrl || owner?.navigationEndpoint?.browseEndpoint?.canonicalBaseUrl;
    return {
        id: details.videoId, title: details.title, description: details.shortDescription, keywords: details.keywords,
        type: (canonical?.short ?? target.short) ? 'short' : 'video',
        channel: { id: details.channelId, title: details.author, url: url?.startsWith('/') ? origin + url : url },
        thumbnail: details.thumbnail?.thumbnails?.at(-1)?.url, genre: meta?.category,
        durationMs: seconds === null ? null : seconds * 1000,
        viewCountInt: integer(details.viewCount ?? meta?.viewCount), likeCountInt: integer(meta?.likeCount),
        commentCountText: text(find(comments, 'contextualInfo')) || text(find(main, 'commentsEntryPointHeaderRenderer')?.commentCount),
        publishDate: meta?.publishDate, publishDateText: text(info?.dateText),
        ownerByline: { subscriberCountText: text(owner?.subscriberCountText) },
        captionTracks: player.captions?.playerCaptionsTracklistRenderer?.captionTracks,
        isPaidPromotion: player.paidContentOverlay ? true : null,
        chapters: chapters(data ?? {}),
        watchNextVideos: watch?.secondaryResults?.secondaryResults?.results
            ?.flatMap(item => item.itemSectionRenderer?.contents ?? [item]).map(recommended).filter(Boolean)
    };
}

function normalizeVideo(raw, target, managed) {
    if (managed && (raw?.success !== true || raw.error || raw.isPrivate)) invalid();
    const author = channel(raw?.channel);
    const thumbnail = image(raw?.thumbnail);
    const durationMs = integer(raw?.durationMs);
    if (!author || !thumbnail || raw.id !== target.id || typeof raw.title !== 'string' || !raw.title.trim() ||
        (raw.url && parseVideoUrl(raw.url)?.id !== target.id) ||
        (durationMs == null && integer(raw.viewCountInt) == null && count(text(raw.viewCountText)) === null)) invalid();
    const metrics = {};
    for (const name of ['viewCount', 'likeCount', 'commentCount']) {
        const label = text(raw[name + 'Text']);
        const value = integer(raw[name + 'Int']) ?? count(label);
        metrics[name + 'Int'] = value;
        metrics[name + 'Text'] = label ?? (value == null ? null : name === 'viewCount' ? value.toLocaleString('en-US') : String(value));
    }
    const description = text(raw.description);
    const links = description?.match(/https?:\/\/[^\s<>"]+/g) ?? [];
    for (const link of raw.descriptionLinks ?? []) {
        if (typeof link === 'string' && /^https?:\/\/[^\s]+$/.test(link)) links.push(link);
    }
    const byline = channel({ ...raw.ownerByline, id: raw.ownerByline?.channelId, title: raw.ownerByline?.name }) || author;
    const uploader = channel({ ...raw.uploader, id: raw.uploader?.channelId, title: raw.uploader?.author }) || author;
    return {
        id: raw.id, url: target.url, type: raw.type === 'short' ? 'short' : 'video', title: raw.title, thumbnail,
        description, descriptionLinks: [...new Set(links)], ...metrics, channel: author, genre: text(raw.genre),
        keywords: (raw.keywords ?? []).filter(k => typeof k === 'string'), publishDate: timestamp(raw.publishDate),
        publishDateText: text(raw.publishDateText), durationMs, durationFormatted: durationMs == null ? null : duration(durationMs),
        isPaidPromotion: typeof raw.isPaidPromotion === 'boolean' ? raw.isPaidPromotion : null,
        isMadeWithAI: typeof raw.isMadeWithAI === 'boolean' ? raw.isMadeWithAI : null, aiDisclosure: text(raw.aiDisclosure),
        ownerByline: { channelId: byline.id, name: byline.title, url: byline.url,
            subscriberCountText: text(raw.ownerByline?.subscriberCountText),
            badges: (raw.ownerByline?.badges ?? []).filter(b => typeof b === 'string') },
        uploader: { channelId: uploader.id, author: uploader.title, url: uploader.url },
        collaborators: (raw.collaborators ?? []).map(channel).filter(Boolean),
        chapters: (raw.chapters ?? []).filter(c => text(c?.title)).map(c => ({ title: text(c.title), startTimeSeconds: integer(c.startTimeSeconds) })),
        watchNextVideos: (raw.watchNextVideos ?? []).slice(0, 30).map(nextVideo).filter(Boolean),
        descriptionCards: [], most_replayed: null, storyboardSpec: null,
        // Playback and timed-text URLs can contain transient account or session parameters.
        captionTracks: (raw.captionTracks ?? []).filter(t => typeof t?.languageCode === 'string').map(t => ({
            name: { simpleText: text(t.name) }, languageCode: t.languageCode, vssId: text(t.vssId),
            kind: text(t.kind), isTranslatable: t.isTranslatable === true, trackName: text(t.trackName)
        }))
    };
}

async function watchHtml(target, options) {
    options.headers['Accept-Language'] = target.language;
    const response = await axios.get(target.url + '&hl=' + target.language, { ...options, responseType: 'text' });
    if (!response.headers['content-type']?.includes('text/html')) invalid();
    return response.data;
}

async function readVideo(target, proxy) {
    return fromWatch(await watchHtml(target, { ...publicOptions(proxy), signal: AbortSignal.timeout(9500) }), target);
}

module.exports = { embedded, watchHtml, parseVideoUrl, readVideo, fromWatch, normalizeVideo, missingVideo };
