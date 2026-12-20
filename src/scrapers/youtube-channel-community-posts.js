const axios = require('axios');
const { parseDocument, parseTarget, publicOptions, find, text, count } = require('./youtube');
const { expired } = require('../services/youtube-cursor');

const origin = 'https://www.youtube.com';
function invalid() { throw Error('Incomplete community posts'); }

function owner(raw, target) {
    const canonical = parseTarget({ url: raw?.url });
    const handle = raw?.handle ? parseTarget({ handle: raw.handle }) : canonical;
    const name = handle?.kind === 'handle' ? handle.value : null;
    if (typeof raw?.id !== 'string' || !/^UC[\w-]{22}$/.test(raw.id) ||
        (canonical?.kind === 'channelId' && canonical.value !== raw.id) ||
        (canonical?.kind === 'handle' && canonical.value.toLowerCase() !== name?.toLowerCase()) ||
        (target.kind === 'channelId' ? raw.id !== target.value : name?.toLowerCase() !== target.value.toLowerCase())) invalid();
    return { id: raw.id, title: text(raw.title), handle: name?.slice(1) ?? null,
        url: origin + (name ? handle.path : '/channel/' + raw.id) };
}

function imageUrl(value) {
    if (!value) return null;
    if (typeof value !== 'string') invalid();
    const url = new URL(value);
    if (url.protocol !== 'https:' || url.username || url.password ||
        !/(^|\.)(ggpht\.com|googleusercontent\.com|ytimg\.com|youtube\.com)$/.test(url.hostname)) invalid();
    return url.href;
}

function number(value, label) {
    return Number.isSafeInteger(value) && value >= 0 ? value : count(label);
}

function video(raw) {
    if (!raw) return null;
    const id = raw.videoId ?? raw.id;
    const title = text(raw.title);
    if (typeof id !== 'string' || !/^[\w-]{11}$/.test(id) || !title?.trim()) invalid();
    const viewCountText = text(raw.viewCountText) || text(raw.shortViewCountText);
    const lengthText = text(raw.lengthText);
    const seconds = /^(?:\d+:)?\d+:[0-5]\d$/.test(lengthText)
        ? lengthText.split(':').reduce((total, part) => total * 60 + Number(part), 0) : null;
    return { id, title, thumbnail: imageUrl(raw.thumbnail?.thumbnails?.at(-1)?.url ?? raw.thumbnail),
        url: origin + '/watch?v=' + id, viewCountText, viewCountInt: number(raw.viewCountInt, viewCountText),
        publishedTimeText: text(raw.publishedTimeText), lengthText, lengthSeconds: number(raw.lengthSeconds ?? seconds, null) };
}

function card(item, channel) {
    const thread = item.backstagePostThreadRenderer ?? item.postThreadRenderer;
    const raw = thread?.post?.backstagePostRenderer ?? thread?.post?.postRenderer ?? item.backstagePostRenderer;
    if (!raw || raw.authorEndpoint?.browseEndpoint?.browseId !== channel.id) invalid();
    const attachment = raw.backstageAttachment;
    const pictures = attachment?.postMultiImageRenderer?.images ??
        (attachment?.backstageImageRenderer ? [attachment] : []);
    const images = pictures.map(p => p.backstageImageRenderer?.image?.thumbnails?.at(-1)?.url);
    if (images.some(url => !url)) invalid();
    const runs = raw.contentText?.runs;
    const content = runs ? runs.map(r => r.text ?? r.emoji?.shortcuts?.[0] ?? r.emoji?.emojiId ?? '').join('') : text(raw.contentText);
    return { id: raw.postId, content, images, likeCountText: text(raw.voteCount),
        publishedTimeText: text(raw.publishedTimeText), video: attachment?.videoRenderer };
}

function page(items, channel, version) {
    if (!Array.isArray(items) || !items.length) invalid();
    const posts = [];
    let token = null;
    for (const item of items) {
        if (item.continuationItemRenderer) {
            if (token) invalid();
            token = find(item.continuationItemRenderer, 'continuationCommand')?.token;
            if (!token) invalid();
        } else posts.push(card(item, channel));
    }
    if (!posts.length) invalid();
    return { posts, channel, version, token };
}

function firstPage(html, target) {
    const data = parseDocument(html);
    const meta = data.metadata.channelMetadataRenderer;
    const channel = owner({ id: meta.externalId, title: meta.title, url: meta.vanityChannelUrl }, target);
    const tabs = data.contents?.twoColumnBrowseResultsRenderer?.tabs || [];
    const tab = tabs.find(t => t.tabRenderer?.selected)?.tabRenderer;
    if (!['Posts', 'Community'].includes(tab?.title)) invalid();
    const sections = tab.content?.sectionListRenderer?.contents;
    const items = sections?.flatMap(s => s.itemSectionRenderer?.contents ?? [s]);
    if (items?.length === 1 && /no (?:public )?posts|hasn.t posted|hasn.t made any posts/i.test(text(items[0].messageRenderer?.text))) {
        return { posts: [], channel, token: null };
    }
    const version = html.match(/"INNERTUBE_CLIENT_VERSION"\s*:\s*"([\d.]+)"/)?.[1];
    return page(items, channel, version);
}

async function readCommunityPosts(target, proxy) {
    const options = publicOptions(proxy);
    if (!target.cursor) {
        const response = await axios.get(origin + target.path + '/posts?hl=en', { ...options, responseType: 'text' });
        if (!response.headers['content-type']?.includes('text/html')) invalid();
        return firstPage(response.data, target);
    }
    const { token, version, channel } = target.cursor;
    const { data, status } = await axios.post(origin + '/youtubei/v1/browse?prettyPrint=false', {
        context: { client: { clientName: 'WEB', clientVersion: version, hl: 'en' } }, continuation: token
    }, { ...options, validateStatus: code => [200, 400, 404].includes(code) });
    if (status !== 200) expired();
    const actions = data.onResponseReceivedActions || data.onResponseReceivedEndpoints || [];
    const items = actions.find(c => c.appendContinuationItemsAction)?.appendContinuationItemsAction.continuationItems;
    if (items?.length === 0) expired();
    return page(items, channel, version);
}

function normalizePosts(raw, target, managed) {
    if (managed && (raw?.success !== true || raw.error)) invalid();
    if (!Array.isArray(raw?.posts)) invalid();
    const channel = managed ? undefined : owner(raw.channel, target);
    const posts = raw.posts.map(p => {
        const id = p.id;
        const content = typeof p.content === 'string' ? p.content : null;
        const images = [...new Set([p.image, ...(p.images ?? [])].filter(Boolean).map(imageUrl))];
        const attached = video(p.video);
        if (typeof id !== 'string' || !/^[\w-]{10,128}$/.test(id) || (!content?.trim() && !images.length && !attached)) invalid();
        const likeCountText = text(p.likeCountText);
        return { id, url: origin + '/post/' + id, channel: channel || owner(p.channel, target), content,
            image: images[0] ?? null, images, likeCountText, likeCount: number(p.likeCount, likeCountText),
            publishedTimeText: text(p.publishedTimeText),
            publishedTime: typeof p.publishedTime === 'string' && Number.isFinite(Date.parse(p.publishedTime)) ? p.publishedTime : null,
            video: attached };
    });
    if (posts.some(p => p.channel.id !== posts[0].channel.id)) invalid();
    return { posts, channel, version: managed ? undefined : raw.version, token: managed ? raw.continuationToken ?? null : raw.token };
}

module.exports = { readCommunityPosts, firstPage, normalizePosts };
