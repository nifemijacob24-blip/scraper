const axios = require('axios');
const { publicOptions, parseTarget, parseDocument, find, count, text } = require('./youtube');
const { expired } = require('../services/youtube-cursor');

const origin = 'https://www.youtube.com';
function invalid() { throw Error('Invalid channel playlists'); }

function owner(data, target) {
    const id = data?.id;
    const canonical = parseTarget({ url: data?.channelUrl });
    const handle = data?.handle ? parseTarget({ handle: data.handle }) : canonical;
    const name = handle?.kind === 'handle' ? handle.value : null;
    if (typeof id !== 'string' || !/^UC[\w-]{22}$/.test(id) ||
        (canonical?.kind === 'channelId' && canonical.value !== id) ||
        (canonical?.kind === 'handle' && canonical.value.toLowerCase() !== name?.toLowerCase()) ||
        (target.kind === 'channelId' ? id !== target.value : name?.toLowerCase() !== target.value.toLowerCase())) invalid();
    return { id, title: text(data.title), handle: name?.slice(1) ?? null,
        channelUrl: origin + (name ? handle.path : '/channel/' + id) };
}

function playlist(item, channel) {
    const { id, title, videoId, videoCount, thumbnail } = item;
    if (typeof id !== 'string' || !/^[\w-]{8,128}$/.test(id) || typeof title !== 'string' || !title.trim() ||
        (videoId != null && (typeof videoId !== 'string' || !/^[\w-]{11}$/.test(videoId))) ||
        (videoCount != null && (!Number.isSafeInteger(videoCount) || videoCount < 0)) ||
        (thumbnail != null && (typeof thumbnail !== 'string' || !/^https:\/\/[\w.-]+\/\S+$/i.test(thumbnail))) ||
        (thumbnail == null && videoCount == null && !videoId)) invalid();
    return { type: 'playlist', id, title, thumbnail: thumbnail ?? null, playlistUrl: origin + '/playlist?list=' + id,
        videoId: videoId ?? null, videoUrl: videoId ? origin + '/watch?v=' + videoId : null,
        videoCount: videoCount ?? null, channel };
}

function card(item) {
    const content = item.richItemRenderer?.content || item;
    const model = content.lockupViewModel;
    const legacy = content.gridPlaylistRenderer || content.playlistRenderer;
    if (model ? model.contentType !== 'LOCKUP_CONTENT_TYPE_PLAYLIST' : !legacy) invalid();
    const sources = model ? find(model.contentImage, 'sources') : legacy.thumbnail?.thumbnails || legacy.thumbnails?.[0]?.thumbnails;
    const thumbnail = sources?.at(-1)?.url;
    const label = model ? text(find(model.contentImage, 'thumbnailBadgeViewModel')?.text) :
        legacy.videoCount || text(legacy.videoCountText);
    const watch = find(content, 'watchEndpoint');
    const videoId = watch?.videoId ?? thumbnail?.match(/\/vi(?:_webp)?\/([\w-]{11})\//)?.[1];
    return {
        id: model?.contentId ?? legacy?.playlistId,
        title: text(model?.metadata?.lockupMetadataViewModel?.title ?? legacy?.title),
        videoCount: count(label == null ? null : String(label)), thumbnail, videoId
    };
}

function parseItems(items, channel, version) {
    if (!Array.isArray(items) || !items.length) invalid();
    let token = null;
    const playlists = [];
    for (const item of items) {
        if (item.continuationItemRenderer) {
            if (token) invalid();
            token = find(item.continuationItemRenderer, 'continuationCommand')?.token;
            if (!token) invalid();
        } else {
            playlists.push(card(item));
        }
    }
    if (!playlists.length) invalid();
    return { playlists, channel, token, version };
}

function firstPage(html, target) {
    const data = parseDocument(html);
    const meta = data.metadata.channelMetadataRenderer;
    const channel = owner({ id: meta.externalId, title: meta.title, channelUrl: meta.vanityChannelUrl }, target);
    const tabs = data.contents?.twoColumnBrowseResultsRenderer?.tabs || [];
    const tab = tabs.find(t => t.tabRenderer?.selected)?.tabRenderer;
    if (tab?.title !== 'Playlists') invalid();
    const grid = find(tab.content, 'gridRenderer');
    const items = grid?.items ?? tab.content?.richGridRenderer?.contents;
    const message = text(find(tab.content, 'messageRenderer')?.text);
    if (!items?.length && /(?:no (?:public )?playlists|hasn.t (?:created|made) any playlists|doesn.t have any playlists)/i.test(message)) {
        return { playlists: [], channel, token: null };
    }
    const version = html.match(/"INNERTUBE_CLIENT_VERSION"\s*:\s*"([\d.]+)"/)?.[1];
    return parseItems(items, channel, version);
}

async function readPlaylists(target, proxy) {
    const options = publicOptions(proxy);
    if (!target.cursor) {
        const response = await axios.get(origin + target.path + '/playlists?hl=en', { ...options, responseType: 'text' });
        if (!response.headers['content-type']?.includes('text/html')) invalid();
        return firstPage(response.data, target);
    }
    const { token, version, channel } = target.cursor;
    const { data, status } = await axios.post(origin + '/youtubei/v1/browse?prettyPrint=false', {
        context: { client: { clientName: 'WEB', clientVersion: version, hl: 'en' } }, continuation: token
    }, { ...options, validateStatus: code => [200, 400, 404].includes(code) });
    if (status !== 200) expired();
    const meta = data.metadata?.channelMetadataRenderer;
    if (meta?.externalId && meta.externalId !== channel.id) invalid();
    const commands = data.onResponseReceivedActions || data.onResponseReceivedEndpoints || [];
    const items = commands.find(c => c.appendContinuationItemsAction)?.appendContinuationItemsAction.continuationItems;
    if (items?.length === 0) expired();
    return parseItems(items, owner(channel, target), version);
}

function normalizePage(raw, target, managed) {
    if (managed && (raw?.success !== true || raw.error)) invalid();
    if (!Array.isArray(raw?.playlists)) invalid();
    const channel = managed ? undefined : owner(raw.channel, target);
    const playlists = raw.playlists.map(item => playlist(item, channel || owner(item.channel, target)));
    if (playlists.some(p => p.channel.id !== playlists[0].channel.id)) invalid();
    const token = managed ? raw.continuationToken ?? null : raw.token;
    return { playlists, channel, token, version: managed ? undefined : raw.version };
}

module.exports = { card, readPlaylists, firstPage, normalizePage };
