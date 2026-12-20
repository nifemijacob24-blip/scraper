const axios = require('axios');
const { parseDocument, publicOptions, find, text, count, parseTarget } = require('./youtube');

const origin = 'https://www.youtube.com';
const invalid = () => { throw Error('Incomplete video page'); };
const unavailable = () => { throw Object.assign(Error('Channel unavailable'), { statusCode: 404 }); };
const expired = () => { throw Object.assign(Error('Invalid continuation'), { statusCode: 400 }); };

function video(raw, live = false) {
    const { id, title, views, publishedTime, lengthText } = raw;
    if (typeof id !== 'string' || !/^[\w-]{11}$/.test(id) || typeof title !== 'string' || !title.trim() ||
        (views != null && (!Number.isSafeInteger(views) || views < 0)) ||
        (lengthText != null && typeof lengthText !== 'string') ||
        (publishedTime != null && typeof publishedTime !== 'string') ||
        (!live && !publishedTime && !lengthText && views == null)) invalid();
    return { id, title, url: origin + '/watch?v=' + id, views: views ?? null,
        lengthText: lengthText || null, publishedTime: publishedTime || null };
}

function publicVideo(item) {
    const content = item.richItemRenderer?.content ?? item;
    const old = content.videoRenderer || content.gridVideoRenderer;
    if (old) return video({
        id: old.videoId, title: text(old.title), views: count(text(old.viewCountText) || text(old.shortViewCountText)),
        lengthText: text(old.lengthText), publishedTime: text(old.publishedTimeText)
    });
    const model = content.lockupViewModel;
    const meta = model?.metadata?.lockupMetadataViewModel;
    if (!meta || (model.contentType && model.contentType !== 'LOCKUP_CONTENT_TYPE_VIDEO')) invalid();
    const parts = meta.metadata?.contentMetadataViewModel?.metadataRows?.flatMap(row => row.metadataParts || []) || [];
    const views = parts.find(p => /\bviews?$/i.test(p.accessibilityLabel || text(p.text)));
    const published = parts.find(p => /\bago$/i.test(p.accessibilityLabel || text(p.text)));
    return video({ id: model.contentId, title: text(meta.title), views: count(text(views?.text)),
        publishedTime: published?.accessibilityLabel || text(published?.text),
        lengthText: text(find(model.contentImage, 'thumbnailBadgeViewModel')?.text) });
}

function page(items, version, allowEmpty = false) {
    if (!Array.isArray(items)) invalid();
    const videos = [];
    let token = null;
    for (const item of items) {
        if (item.continuationItemRenderer) {
            if (token) invalid();
            token = find(item.continuationItemRenderer, 'continuationCommand')?.token;
            if (!token) invalid();
        } else if (item.messageRenderer && /no videos|hasn.t uploaded|doesn.t have any videos/i.test(text(item.messageRenderer.text))) {
            allowEmpty = true;
        } else {
            videos.push(publicVideo(item));
        }
    }
    if (!videos.length && (!allowEmpty || token)) invalid();
    return { videos, token, version };
}

function firstPage(html, target) {
    const data = parseDocument(html);
    const meta = data.metadata.channelMetadataRenderer;
    const handle = parseTarget({ url: meta.vanityChannelUrl });
    if (!parseTarget({ channelId: meta.externalId }) ||
        (target.kind === 'channelId' ? meta.externalId !== target.value :
            handle?.kind !== 'handle' || handle.value.toLowerCase() !== target.value.toLowerCase())) invalid();
    const tabs = data.contents?.twoColumnBrowseResultsRenderer?.tabs || [];
    const tab = tabs.find(t => t.tabRenderer?.selected)?.tabRenderer;
    if (tab?.title !== 'Videos') {
        if (tab && !tabs.some(t => t.tabRenderer?.title === 'Videos') &&
            /no videos|hasn.t uploaded|doesn.t have any videos/i.test(text(find(tab.content, 'messageRenderer')?.text))) {
            return { videos: [], token: null };
        }
        invalid();
    }
    const grid = tab.content?.richGridRenderer;
    if (!grid) return page([{ messageRenderer: find(tab.content, 'messageRenderer') }]);
    const version = html.match(/"INNERTUBE_CLIENT_VERSION"\s*:\s*"([\d.]+)"/)?.[1];
    const chips = grid.header?.chipBarViewModel?.chips || grid.header?.feedFilterChipBarRenderer?.contents || [];
    const sort = chips.map(c => c.chipViewModel || c.chipCloudChipRenderer)
        .find(c => text(c?.text)?.toLowerCase() === target.sort);
    if (!sort && (chips.length || target.sort !== 'latest')) invalid();
    if (sort && !(sort.selected || sort.isSelected)) {
        const command = find(sort, 'continuationCommand');
        if (!command?.token) invalid();
        return { sortToken: command.token, version };
    }
    return page(grid.contents, version);
}

async function readVideos(target, proxy) {
    const options = publicOptions(proxy);
    let { token, version } = target.cursor || {};
    if (!token) {
        const response = await axios.get(origin + target.path + '/videos?hl=en', { ...options, responseType: 'text' });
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
        .find(list => list?.some(i => i.richItemRenderer || i.videoRenderer));
    if (!items && target.cursor && commands.some(c => c.appendContinuationItemsAction?.continuationItems?.length === 0)) expired();
    return page(items, version);
}

function managedVideos(payload, target) {
    const output = payload?.output;
    if (payload?.error || payload?.success === false) invalid();
    if (output?.found === false) return target.cursor ? expired() : unavailable();
    const data = output?.data;
    if (output?.found !== true || !Array.isArray(data?.videos) || data.nextCursor === undefined ||
        (data.channelId && target.kind === 'channelId' && data.channelId !== target.value)) invalid();
    return { videos: data.videos.map(row => video(row)), token: data.nextCursor };
}

module.exports = { readVideos, managedVideos, firstPage, expired, video };
