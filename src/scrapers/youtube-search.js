const axios = require('axios');
const { publicOptions, find, text, count, parseTarget } = require('./youtube');
const { embedded } = require('./youtube-video');
const { video } = require('./youtube-channel-videos');
const { card: playlist } = require('./youtube-channel-playlists');
const { card: short } = require('./youtube-channel-shorts');
const { expired } = require('../services/youtube-cursor');

const origin = 'https://www.youtube.com';
const dates = { today: 2, week: 3, month: 4, year: 5 };
const types = { all: 0, video: 1, channel: 2, playlist: 3, shorts: 9, live: 0 };
const durations = { short: 4, medium: 5, long: 2 };
function invalid() { throw Error('Incomplete search results'); }

// Encode the public search page's filter fields by field number.
function searchUrl({ query, region, sort, uploadDate, type, duration }) {
    const url = new URL('/results', origin);
    url.search = new URLSearchParams({ search_query: query, hl: 'en', gl: region });
    const fields = [];
    if (uploadDate) fields.push(8, dates[uploadDate]);
    if (types[type]) fields.push(16, types[type]);
    if (duration) fields.push(24, durations[duration]);
    if (type === 'live') fields.push(64, 1);
    const bytes = sort === 'popular' ? [8, 3] : [];
    if (fields.length) bytes.push(18, fields.length, ...fields);
    if (bytes.length) url.searchParams.set('sp', Buffer.from(bytes).toString('base64'));
    return url.href;
}

function image(value) {
    if (typeof value !== 'string' || !URL.canParse(value)) return null;
    const url = new URL(value);
    if (url.protocol !== 'https:' || url.username || url.password || url.port ||
        !['i.ytimg.com', 'i9.ytimg.com', 'yt3.ggpht.com', 'yt3.googleusercontent.com'].includes(url.hostname)) return null;
    return url.origin + url.pathname;
}

function resultVideo(raw, live = false) {
    const item = video(raw, live === true);
    if (typeof raw.channel !== 'string' || !raw.channel.trim()) invalid();
    const author = parseTarget({ channelId: raw.authorId });
    const link = parseTarget({ url: raw.authorUrl });
    return { ...item, channel: raw.channel, image: image(raw.image),
        ...(author && { authorId: author.value }),
        ...(link && { authorUrl: origin + link.path }),
        ...(Number.isFinite(raw.createdUtc) && { createdUtc: raw.createdUtc }),
        ...(image(raw.authorAvatarUrl) && { authorAvatarUrl: image(raw.authorAvatarUrl) }) };
}

function publicVideo(row, target) {
    const owner = row.ownerText || row.longBylineText || row.shortBylineText;
    const browse = find(owner, 'browseEndpoint');
    const live = row.badges?.some(b => b.metadataBadgeRenderer?.style === 'BADGE_STYLE_TYPE_LIVE_NOW');
    const data = resultVideo({
        id: row.videoId, title: text(row.title), channel: text(owner), authorId: browse?.browseId,
        authorUrl: browse?.canonicalBaseUrl && origin + browse.canonicalBaseUrl,
        image: row.thumbnail?.thumbnails?.at(-1)?.url,
        authorAvatarUrl: row.channelThumbnailSupportedRenderers?.channelThumbnailWithLinkRenderer?.thumbnail?.thumbnails?.at(-1)?.url,
        views: count(text(row.viewCountText)?.replace(/ watching$/, '')), lengthText: text(row.lengthText),
        publishedTime: text(row.publishedTimeText)
    }, live);
    if (target.includeExtras) {
        data.description = text(row.detailedMetadataSnippets?.[0]?.snippetText || row.descriptionSnippet);
        data.verified = row.ownerBadges?.some(b => /VERIFIED/.test(b.metadataBadgeRenderer?.style)) ?? null;
    }
    return { data, live };
}

function parseItems(items, version, target) {
    if (!Array.isArray(items)) invalid();
    const groups = { videos: [], channels: [], playlists: [], shorts: [], lives: [] };
    let token = null, empty = false;
    function add(group, item) {
        if (target.type !== 'all' && group !== target.type + 's' && group !== target.type &&
            !(target.type === 'video' && group === 'lives')) return;
        if (!item.id || !item.title?.trim()) invalid();
        groups[group].push(item);
    }
    function collect(row) {
        if (row.videoRenderer) {
            if (!['all', 'live', 'video'].includes(target.type)) return;
            const { data, live } = publicVideo(row.videoRenderer, target);
            if (target.type === 'live' && !live) return;
            add(live ? 'lives' : 'videos', data);
        } else if (row.channelRenderer) {
            const c = row.channelRenderer;
            if (!parseTarget({ channelId: c.channelId })) invalid();
            add('channels', { id: c.channelId, title: text(c.title), url: origin + '/channel/' + c.channelId,
                image: image(c.thumbnail?.thumbnails?.at(-1)?.url) });
        } else if (row.playlistRenderer || row.lockupViewModel?.contentType === 'LOCKUP_CONTENT_TYPE_PLAYLIST') {
            const p = playlist(row);
            if (!/^[\w-]{8,100}$/.test(p.id)) invalid();
            add('playlists', { id: p.id, title: p.title, url: origin + '/playlist?list=' + p.id,
                image: image(p.thumbnail), videoCount: p.videoCount });
        } else if (row.shortsLockupViewModel || row.reelItemRenderer) {
            const s = short(row);
            if (!/^[\w-]{11}$/.test(s.id)) invalid();
            add('shorts', { id: s.id, title: s.title, url: origin + '/shorts/' + s.id,
                image: image(s.thumbnail), views: count(s.viewCountText) });
        } else if (row.gridShelfViewModel || row.reelShelfRenderer) {
            const shelf = row.gridShelfViewModel || row.reelShelfRenderer;
            for (const entry of shelf.contents || shelf.items || []) {
                if (entry.shortsLockupViewModel || entry.reelItemRenderer) collect(entry);
            }
        } else if (row.backgroundPromoRenderer || row.messageRenderer) {
            if (/no results|didn.t match any/i.test(text(row.backgroundPromoRenderer?.title || row.messageRenderer?.text))) empty = true;
        }
    }
    for (const item of items) {
        if (item.continuationItemRenderer) {
            if (token || !(token = find(item, 'continuationCommand')?.token)) invalid();
        } else for (const row of item.itemSectionRenderer?.contents || [item]) collect(row);
    }
    if (!Object.values(groups).some(g => g.length) && (!empty || token)) invalid();
    return { ...groups, token, version };
}

async function readSearch(target, proxy) {
    const options = publicOptions(proxy);
    if (!target.cursor) {
        const { data: html, headers } = await axios.get(searchUrl(target), { ...options, responseType: 'text' });
        if (!headers['content-type']?.includes('text/html') ||
            /<title[^>]*>\s*(?:before you continue|sign in|unusual traffic|challenge)/i.test(html)) invalid();
        const data = embedded(html, 'ytInitialData');
        const query = find(data?.header?.searchHeaderRenderer?.searchFilterButton, 'searchEndpoint')?.query;
        if (query && query.trim().toLowerCase() !== target.query.toLowerCase()) invalid();
        const version = html.match(/"INNERTUBE_CLIENT_VERSION":"([\d.]+)"/)?.[1];
        return parseItems(data?.contents?.twoColumnSearchResultsRenderer?.primaryContents?.sectionListRenderer?.contents, version, target);
    }
    const { token, version } = target.cursor;
    const { data, status } = await axios.post(origin + '/youtubei/v1/search', {
        context: { client: { clientName: 'WEB', clientVersion: version, hl: 'en', gl: target.region } },
        continuation: token
    }, { ...options, validateStatus: code => [200, 400, 404].includes(code) });
    if (status !== 200) expired();
    const items = find(data?.onResponseReceivedCommands || data?.onResponseReceivedActions, 'appendContinuationItemsAction')?.continuationItems;
    if (items?.length === 0) expired();
    return parseItems(items, version, target);
}

module.exports = { readSearch, resultVideo, parseItems, dates, types, durations, searchUrl };
