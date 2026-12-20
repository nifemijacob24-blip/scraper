const axios = require('axios');
const { publicOptions, parseTarget, parseDocument, find, text, count } = require('./youtube');
const { expired } = require('../services/youtube-cursor');

const origin = 'https://www.youtube.com';
function invalid() { throw Error('Incomplete Shorts page'); }

function card(item) {
    const content = item.richItemRenderer?.content ?? item;
    const legacy = content.reelItemRenderer;
    if (legacy) return {
        id: legacy.videoId, title: text(legacy.headline), thumbnail: legacy.thumbnail?.thumbnails?.at(-1)?.url,
        viewCountText: text(legacy.viewCountText)
    };
    const model = content.shortsLockupViewModel;
    if (!model) invalid();
    const meta = model.overlayMetadata;
    const label = meta?.secondRow?.metadataParts?.map(p => text(p.text)).find(t => /\bviews?$/i.test(t));
    const endpoint = model.onTap?.innertubeCommand?.reelWatchEndpoint;
    const entityId = model.entityId?.match(/^shorts-shelf-item-([\w-]{11})$/)?.[1];
    if (entityId && endpoint?.videoId && entityId !== endpoint.videoId) invalid();
    return {
        id: endpoint?.videoId || entityId,
        title: text(meta?.primaryText),
        thumbnail: find(model.thumbnailViewModel ?? model.thumbnail, 'sources')?.at(-1)?.url,
        viewCountText: label || text(meta?.secondaryText)
    };
}

function page(items, version) {
    if (!Array.isArray(items) || !items.length) invalid();
    const shorts = [];
    let token = null;
    for (const item of items) {
        if (item.continuationItemRenderer) {
            if (token) invalid();
            token = find(item.continuationItemRenderer, 'continuationCommand')?.token;
            if (!token) invalid();
        } else shorts.push(card(item));
    }
    if (!shorts.length) invalid();
    return { shorts, token, version };
}

function firstPage(html, target) {
    const data = parseDocument(html);
    const meta = data.metadata.channelMetadataRenderer;
    const handle = parseTarget({ url: meta.vanityChannelUrl });
    if (!parseTarget({ channelId: meta.externalId }) || (target.kind === 'channelId'
        ? meta.externalId !== target.value
        : handle?.kind !== 'handle' || handle.value.toLowerCase() !== target.value.toLowerCase())) invalid();
    const tabs = data.contents?.twoColumnBrowseResultsRenderer?.tabs ?? [];
    const tab = tabs.find(t => t.tabRenderer?.selected)?.tabRenderer;
    if (tab?.title !== 'Shorts') invalid();
    const grid = tab.content?.richGridRenderer;
    if (!grid?.contents?.some(i => !i.messageRenderer) &&
        /no (?:public )?shorts|hasn.t (?:posted|uploaded) any shorts/i.test(text(find(tab.content, 'messageRenderer')?.text))) {
        return { shorts: [], token: null };
    }
    if (!grid) invalid();
    const version = html.match(/"INNERTUBE_CLIENT_VERSION"\s*:\s*"([\d.]+)"/)?.[1];
    const chips = grid.header?.chipBarViewModel?.chips ?? grid.header?.feedFilterChipBarRenderer?.contents ?? [];
    const sort = chips.map(c => c.chipViewModel ?? c.chipCloudChipRenderer)
        .find(c => text(c?.text)?.toLowerCase().replace(/^latest$/, 'newest') === target.sort);
    if (!sort && (chips.length || target.sort !== 'newest')) invalid();
    if (sort && !(sort.selected || sort.isSelected)) {
        const sortToken = find(sort, 'continuationCommand')?.token;
        if (!sortToken) invalid();
        return { sortToken, version };
    }
    return page(grid.contents, version);
}

async function readShorts(target, proxy) {
    const options = publicOptions(proxy);
    let { token, version } = target.cursor || {};
    if (!target.cursor) {
        const response = await axios.get(origin + target.path + '/shorts?hl=en', { ...options, responseType: 'text' });
        if (!response.headers['content-type']?.includes('text/html')) invalid();
        const first = firstPage(response.data, target);
        if (!first.sortToken) return first;
        token = first.sortToken;
        version = first.version;
    }
    if (!version || typeof token !== 'string' || token.length > 8192) invalid();
    const { data, status } = await axios.post(origin + '/youtubei/v1/browse?prettyPrint=false', {
        context: { client: { clientName: 'WEB', clientVersion: version, hl: 'en' } }, continuation: token
    }, { ...options, validateStatus: code => [200, 400, 404].includes(code) });
    if (status !== 200) {
        if (target.cursor) expired();
        invalid();
    }
    const commands = data.onResponseReceivedActions || data.onResponseReceivedEndpoints || [];
    const items = commands.map(c => (c.appendContinuationItemsAction || c.reloadContinuationItemsCommand)?.continuationItems)
        .find(list => list?.some(i => i.richItemRenderer || i.shortsLockupViewModel || i.reelItemRenderer));
    if (!items && target.cursor && commands.some(c => c.appendContinuationItemsAction?.continuationItems?.length === 0)) expired();
    return page(items, version);
}

function numeric(value) {
    return Number.isSafeInteger(value) && value >= 0 ? value : null;
}

function short(raw) {
    const { id, title, thumbnail, publishDate } = raw;
    if (typeof id !== 'string' || !/^[\w-]{11}$/.test(id) || typeof title !== 'string' || !title.trim() ||
        (raw.type && raw.type !== 'short') || typeof thumbnail !== 'string') invalid();
    const image = new URL(thumbnail);
    if (image.protocol !== 'https:' || image.username || image.password ||
        !/(^|\.)(ytimg\.com|youtube\.com|ggpht\.com|googleusercontent\.com)$/.test(image.hostname)) invalid();
    const viewCountText = text(raw.viewCountText);
    const likeCountText = text(raw.likeCountText);
    const commentCountText = text(raw.commentCountText);
    return {
        type: 'short', id, url: origin + '/watch?v=' + id, title, thumbnail: image.href,
        viewCountText, viewCountInt: numeric(raw.viewCountInt) ?? (/^no views$/i.test(viewCountText) ? null : count(viewCountText)),
        description: text(raw.description), commentCountText, commentCountInt: numeric(raw.commentCountInt) ?? count(commentCountText),
        likeCountText, likeCountInt: numeric(raw.likeCountInt) ?? count(likeCountText),
        publishDate: typeof publishDate === 'string' && /T.*(Z|[+-]\d\d:\d\d)$/.test(publishDate) &&
            Number.isFinite(Date.parse(publishDate)) ? publishDate : null,
        genre: text(raw.genre), durationMs: numeric(raw.durationMs), durationFormatted: text(raw.durationFormatted)
    };
}

function normalizeShorts(raw, target, managed) {
    if (managed && (raw?.success !== true || raw.error)) invalid();
    if (!Array.isArray(raw?.shorts)) invalid();
    if (target.kind === 'channelId' && raw.channelId && raw.channelId !== target.value) invalid();
    return { shorts: raw.shorts.map(short), version: managed ? undefined : raw.version,
        token: managed ? raw.continuationToken ?? null : raw.token };
}

module.exports = { card, firstPage, readShorts, normalizeShorts };
