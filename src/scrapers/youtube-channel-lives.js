const axios = require('axios');
const { parseDocument, parseTarget, publicOptions, find, text, count } = require('./youtube');
const { expired } = require('../services/youtube-cursor');

const origin = 'https://www.youtube.com';
function invalid() { throw Error('Incomplete stream page'); }

function thumbnail(url) {
    if (typeof url !== 'string') return null;
    const parsed = new URL(url);
    if (parsed.protocol !== 'https:' || parsed.username || parsed.password ||
        !/(^|\.)(ytimg\.com|googleusercontent\.com|ggpht\.com|youtube\.com)$/.test(parsed.hostname)) invalid();
    return parsed.href;
}

function owner(raw, target) {
    const handle = parseTarget({ handle: raw?.handle });
    if (typeof raw?.id !== 'string' || !/^UC[\w-]{22}$/.test(raw.id) ||
        (target.kind === 'channelId' ? raw.id !== target.value :
            handle?.value.toLowerCase() !== target.value.toLowerCase())) invalid();
    return { id: raw.id, title: text(raw.title), handle: handle?.value.slice(1) ?? null,
        thumbnail: thumbnail(raw.thumbnail) };
}

function duration(label) {
    if (!/^(?:\d+:)?\d+:[0-5]\d$/.test(label)) return null;
    const seconds = label.split(':').reduce((n, part) => n * 60 + Number(part), 0);
    return Number.isSafeInteger(seconds) ? seconds : null;
}

function stream(raw, channel) {
    const { id, title } = raw;
    const lengthText = text(raw.lengthText);
    const publishedTimeText = text(raw.publishedTimeText);
    const viewCountText = text(raw.viewCountText);
    const lengthSeconds = duration(lengthText);
    if (typeof id !== 'string' || !/^[\w-]{11}$/.test(id) || typeof title !== 'string' || !title.trim() ||
        (raw.type && raw.type !== 'live') ||
        (lengthSeconds == null && !/^(LIVE|Upcoming)$/i.test(lengthText) &&
            !/^(Streamed |Scheduled for )/i.test(publishedTimeText) && !/ (watching|waiting)$/i.test(viewCountText))) invalid();
    const viewCountInt = Number.isSafeInteger(raw.viewCountInt) && raw.viewCountInt >= 0
        ? raw.viewCountInt : count(viewCountText?.replace(/\s+(watching|waiting)$/i, ''));
    return { type: 'live', id, url: origin + '/watch?v=' + id, title, thumbnail: thumbnail(raw.thumbnail),
        channel, viewCountText, viewCountInt, publishedTimeText,
        publishedTime: typeof raw.publishedTime === 'string' && Number.isFinite(Date.parse(raw.publishedTime)) ? raw.publishedTime : null,
        lengthText, lengthSeconds, badges: Array.isArray(raw.badges) ? raw.badges.filter(b => typeof b === 'string') : [] };
}

function card(item) {
    const content = item.richItemRenderer?.content ?? item;
    const old = content.videoRenderer;
    if (old) {
        const badges = old.badges?.map(b => b.metadataBadgeRenderer?.label).filter(Boolean) || [];
        return { id: old.videoId, title: text(old.title), thumbnail: old.thumbnail?.thumbnails?.at(-1)?.url,
            viewCountText: text(old.viewCountText) || text(old.shortViewCountText),
            publishedTimeText: text(old.publishedTimeText), badges,
            lengthText: text(old.lengthText) || text(find(old.thumbnailOverlays, 'thumbnailOverlayTimeStatusRenderer')?.text) ||
                (old.upcomingEventData ? 'Upcoming' : badges.find(b => b === 'LIVE')) };
    }
    const model = content.lockupViewModel;
    if (model?.contentType !== 'LOCKUP_CONTENT_TYPE_VIDEO') invalid();
    const meta = model.metadata?.lockupMetadataViewModel;
    const parts = meta?.metadata?.contentMetadataViewModel?.metadataRows?.flatMap(row => row.metadataParts || []) || [];
    const views = parts.find(p => /\b(views?|watching|waiting)$/i.test(p.accessibilityLabel || text(p.text)));
    const published = parts.find(p => /^(Streamed |Scheduled for )| ago$/i.test(text(p.text)));
    return { id: model.contentId, title: text(meta?.title), thumbnail: find(model.contentImage, 'sources')?.at(-1)?.url,
        viewCountText: text(views?.text), publishedTimeText: text(published?.text),
        lengthText: text(find(model.contentImage, 'thumbnailBadgeViewModel')?.text),
        badges: meta?.badges?.map(b => text(b.badgeViewModel?.badgeText)).filter(Boolean) };
}

function page(items, channel, version) {
    if (!Array.isArray(items) || !items.length) invalid();
    const lives = [];
    let token = null;
    for (const item of items) {
        if (item.continuationItemRenderer) {
            if (token) invalid();
            token = find(item.continuationItemRenderer, 'continuationCommand')?.token;
            if (!token) invalid();
        } else lives.push(card(item));
    }
    if (!lives.length) invalid();
    return { lives, channel, version, token };
}

function firstPage(html, target) {
    const data = parseDocument(html);
    const meta = data.metadata.channelMetadataRenderer;
    const handle = parseTarget({ url: meta.vanityChannelUrl });
    const channel = owner({ id: meta.externalId, title: meta.title,
        handle: handle?.kind === 'handle' ? handle.value : undefined,
        thumbnail: meta.avatar?.thumbnails?.at(-1)?.url }, target);
    const tabs = data.contents?.twoColumnBrowseResultsRenderer?.tabs || [];
    const tab = tabs.find(t => t.tabRenderer?.selected)?.tabRenderer;
    if (tab?.title !== 'Live') invalid();
    const items = tab.content?.richGridRenderer?.contents ?? find(tab.content, 'gridRenderer')?.items;
    const message = text(find(tab.content, 'messageRenderer')?.text);
    if (!items?.some(i => !i.messageRenderer) && /no (?:public )?(?:live ?streams|streams|videos)|hasn.t (?:gone live|streamed)/i.test(message)) {
        return { lives: [], channel, token: null };
    }
    const version = html.match(/"INNERTUBE_CLIENT_VERSION"\s*:\s*"([\d.]+)"/)?.[1];
    return page(items, channel, version);
}

async function readLives(target, proxy) {
    const options = publicOptions(proxy);
    if (!target.cursor) {
        const response = await axios.get(origin + target.path + '/streams?hl=en', { ...options, responseType: 'text' });
        if (!response.headers['content-type']?.includes('text/html')) invalid();
        return firstPage(response.data, target);
    }
    const { token, version, channel } = target.cursor;
    const { status, data } = await axios.post(origin + '/youtubei/v1/browse?prettyPrint=false', {
        context: { client: { clientName: 'WEB', clientVersion: version, hl: 'en' } }, continuation: token
    }, { ...options, validateStatus: code => [200, 400, 404].includes(code) });
    if (status !== 200) expired();
    const id = data.metadata?.channelMetadataRenderer?.externalId;
    if (id && id !== channel.id) invalid();
    const actions = data.onResponseReceivedActions || data.onResponseReceivedEndpoints || [];
    const items = actions.find(c => c.appendContinuationItemsAction)?.appendContinuationItemsAction.continuationItems;
    if (items?.length === 0) expired();
    return page(items, channel, version);
}

function normalizeLives(raw, target, managed) {
    if (managed && (raw?.success !== true || raw.error)) invalid();
    if (!Array.isArray(raw?.lives)) invalid();
    const channel = managed ? undefined : owner(raw.channel, target);
    const lives = raw.lives.map(item => stream(item, channel || owner(item.channel, target)));
    if (lives.some(l => l.channel.id !== lives[0].channel.id)) invalid();
    return { lives, channel, version: managed ? undefined : raw.version,
        token: managed ? raw.continuationToken ?? null : raw.token };
}

module.exports = { readLives, firstPage, normalizeLives };
