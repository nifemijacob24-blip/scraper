const axios = require('axios');
const { publicOptions, find, text, count, parseTarget } = require('./youtube');
const { embedded, watchHtml } = require('./youtube-video');
const { expired, encodeCursor } = require('../services/youtube-cursor');

function invalid() { throw Error('Incomplete comments'); }
function disabled() {
    throw Object.assign(Error('Comments disabled'), { commentsDisabled: true, statusCode: 403 });
}
function checkMessage(message) {
    if (/comments (?:are|have been) (?:turned off|disabled)/i.test(message)) disabled();
    return /^(?:no comments(?: yet)?|be the first to comment)[.!]?$/i.test(message?.trim() || '');
}

function commentSection(html, target) {
    if (typeof html !== 'string' || /<title[^>]*>\s*(?:before you continue|sign in|unusual traffic|sorry|challenge)/i.test(html)) invalid();
    const player = embedded(html, 'ytInitialPlayerResponse');
    if (player?.videoDetails?.videoId && player.videoDetails.videoId !== target.id) invalid();
    const status = player?.playabilityStatus;
    if (player?.videoDetails?.isPrivate || /private video|video (?:has been removed|is private)|confirm your age|members.only/i.test(status?.reason) ||
        (status?.status === 'ERROR' && /^video unavailable[.!]?$/i.test(status.reason))) {
        throw Object.assign(Error('Video unavailable'), { statusCode: 404 });
    }
    const data = embedded(html, 'ytInitialData');
    if (data?.currentVideoEndpoint?.watchEndpoint?.videoId !== target.id) invalid();
    const contents = data.contents?.twoColumnWatchNextResults?.results?.results?.contents;
    const section = contents?.find(row => row.itemSectionRenderer?.targetId === 'comments-section')?.itemSectionRenderer;
    const empty = checkMessage(text(find(section, 'messageRenderer')?.text));
    const token = find(section?.contents?.find(row => row.continuationItemRenderer), 'continuationCommand')?.token;
    const version = html.match(/"INNERTUBE_CLIENT_VERSION":"([\d.]{1,50})"/)?.[1];
    if (empty && !token) return { empty };
    if (!token || !version) invalid();
    return { token, version };
}

function engagement(label, fallback) {
    const value = text(label) || text(fallback);
    return count(value?.trim().replace(/\s+(?:likes?|repl(?:y|ies))$/i, ''));
}

function threadComment(thread, entities) {
    const model = thread.commentViewModel?.commentViewModel;
    const entity = entities.get(model?.commentKey);
    const props = entity?.properties;
    if (!model?.commentId || props?.commentId !== model.commentId) invalid();
    const { author, toolbar } = entity;
    const path = find(author?.channelCommand, 'browseEndpoint')?.canonicalBaseUrl;
    const replies = thread.replies?.commentRepliesRenderer;
    return {
        id: props.commentId, content: text(props.content), publishedTimeText: text(props.publishedTime),
        replyLevel: props.replyLevel,
        author: {
            name: author?.displayName, channelId: author?.channelId, isCreator: author?.isCreator,
            isVerified: author?.isVerified, avatarUrl: author?.avatarThumbnailUrl,
            channelUrl: path && 'https://youtube.com' + path
        },
        engagement: {
            likes: engagement(toolbar?.likeCountA11y, toolbar?.likeCountNotliked),
            replies: engagement(toolbar?.replyCountA11y, toolbar?.replyCount)
        },
        repliesContinuationToken: find(replies?.contents, 'continuationCommand')?.token ?? null
    };
}

function commentPage(data, target, version, switched = false) {
    const actions = data?.onResponseReceivedEndpoints || data?.onResponseReceivedActions;
    if (!Array.isArray(actions)) invalid();
    const sections = actions.map(a => a.reloadContinuationItemsCommand || a.appendContinuationItemsAction)
        .filter(c => c?.targetId === 'comments-section');
    if (!sections.length || sections.some(c => !Array.isArray(c.continuationItems))) invalid();
    const rows = sections.flatMap(c => c.continuationItems);
    const header = rows.find(row => row.commentsHeaderRenderer)?.commentsHeaderRenderer;
    const menu = find(header?.sortMenu, 'subMenuItems');
    const empty = rows.some(row => row.messageRenderer && checkMessage(text(row.messageRenderer.text))) ||
        /^0(?: comments?)?$/i.test(text(header?.countText) || '');
    if (menu) {
        const choice = menu.find(m => /^(top|newest)\b/i.test(m.title) && m.title.toLowerCase().startsWith(target.sort));
        if (!choice) invalid();
        if (!choice.selected) {
            if (target.cursor) expired();
            const sortToken = find(choice, 'continuationCommand')?.token;
            if (switched || !sortToken) invalid();
            return { sortToken };
        }
    } else if (!target.cursor && target.sort === 'newest' && !empty) invalid();

    const mutations = data.frameworkUpdates?.entityBatchUpdate?.mutations || [];
    const entities = new Map();
    for (const mutation of mutations) {
        const entity = mutation.payload?.commentEntityPayload;
        if (!entity?.key) continue;
        if (entities.has(entity.key)) invalid();
        entities.set(entity.key, entity);
    }
    const comments = [];
    let token = null;
    for (const row of rows) {
        if (row.commentThreadRenderer) {
            if (token) invalid();
            comments.push(threadComment(row.commentThreadRenderer, entities));
        } else if (row.continuationItemRenderer) {
            if (token || !(token = find(row.continuationItemRenderer, 'continuationCommand')?.token)) invalid();
        } else if (!row.commentsHeaderRenderer && !row.messageRenderer) invalid();
    }
    if (!comments.length && target.cursor && !token) expired();
    if (empty ? (comments.length || token) : !comments.length) invalid();
    return { comments, token, version };
}

async function readComments(target, proxy) {
    const options = publicOptions(proxy);
    const source = target.cursor || commentSection(await watchHtml({ ...target, language: 'en' }, options), target);
    if (source.empty) return { comments: [], token: null };
    const { token, version } = source;
    async function fetchPage(continuation, switched) {
        if (typeof continuation !== 'string' || !continuation || continuation.length > 8192) invalid();
        const { status, data } = await axios.post('https://www.youtube.com/youtubei/v1/next', {
            context: { client: { clientName: 'WEB', clientVersion: version, hl: 'en', gl: 'US' } }, continuation
        }, { ...options, validateStatus: code => code === 200 || (target.cursor && [400, 404].includes(code)) });
        if (status !== 200) expired();
        return commentPage(data, target, version, switched);
    }
    const first = await fetchPage(token, false);
    return first.sortToken ? fetchPage(first.sortToken, true) : first;
}

function avatar(url) {
    if (typeof url !== 'string' || !URL.canParse(url)) return null;
    const value = new URL(url);
    if (value.protocol !== 'https:' || value.port || value.username || value.password ||
        !['yt3.ggpht.com', 'yt3.googleusercontent.com', 'lh3.googleusercontent.com'].includes(value.hostname)) return null;
    return value.origin + value.pathname;
}

function comment(row) {
    const { id, content, author, publishedTimeText, publishedTime, engagement, repliesContinuationToken } = row;
    if (typeof id !== 'string' || !/^[\w-]{8,128}$/.test(id) || typeof content !== 'string' ||
        typeof publishedTimeText !== 'string' || !publishedTimeText.trim() || row.replyLevel !== 0 ||
        typeof author?.name !== 'string' || !author.name.trim() || !parseTarget({ channelId: author.channelId }) ||
        !engagement || [engagement.likes, engagement.replies].some(n => n != null && (!Number.isSafeInteger(n) || n < 0))) invalid();
    if (repliesContinuationToken != null && (typeof repliesContinuationToken !== 'string' ||
        !/^[\w%+/=.-]{1,8192}$/.test(repliesContinuationToken))) invalid();
    const channel = parseTarget({ url: author.channelUrl });
    const path = channel?.kind === 'handle' ? channel.path : '/channel/' + author.channelId;
    return {
        id, content, publishedTimeText, replyLevel: 0,
        publishedTime: typeof publishedTime === 'string' && Number.isFinite(Date.parse(publishedTime)) ?
            new Date(publishedTime).toISOString() : null,
        author: {
            name: author.name, channelId: author.channelId,
            isVerified: typeof author.isVerified === 'boolean' ? author.isVerified : null,
            isCreator: typeof author.isCreator === 'boolean' ? author.isCreator : null,
            avatarUrl: avatar(author.avatarUrl), channelUrl: 'https://youtube.com' + path
        },
        engagement: { likes: engagement.likes ?? null, replies: engagement.replies ?? null },
        repliesContinuationToken: repliesContinuationToken ?? null
    };
}

function normalizeComments(raw, target, managed) {
    if (managed && (raw?.success !== true || raw.error || (raw.videoId && raw.videoId !== target.id))) invalid();
    if (!Array.isArray(raw?.comments)) invalid();
    const comments = raw.comments.map(comment);
    // A public entity may explicitly contain empty text. Keep its ID and position,
    // but reject pages with no readable comments or a missing content field.
    if (comments.length && comments.every(row => !row.content.trim())) invalid();
    const token = managed ? raw.continuationToken : raw.token;
    if (!comments.length && target.cursor) expired();
    return { comments, continuationToken: encodeCursor(target, managed, { token, version: managed ? undefined : raw.version }, comments) };
}

module.exports = { readComments, normalizeComments, disabled };
