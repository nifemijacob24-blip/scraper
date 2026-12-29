const axios = require('axios');
const cheerio = require('cheerio');
const { groupKey } = require('./facebook-group');
const { agentFor } = require('../services/instagram-basic-profile');

const validCursor = s => typeof s === 'string' && /^[^\s\x00-\x1f\x7f]{1,8192}$/.test(s);
const id = s => typeof s === 'string' && /^[1-9]\d{0,19}$/.test(s);
const keyOf = q => q.group_id || groupKey(q.url);

function story(node) {
    if (node?.__typename !== 'Story' || !id(node.post_id)) throw Error('Missing story');
    const sections = node.comet_sections;
    const content = sections?.content?.story;
    const feedback = sections?.feedback?.story?.story_ufi_container?.story?.feedback_context
        ?.feedback_target_with_context?.comet_ufi_summary_and_actions_renderer?.feedback;
    const text = content?.message?.text || content?.comet_sections?.message?.story?.message?.text;
    const actor = node.actors?.[0] ?? content?.actors?.[0];
    if (!text && !node.attachments?.length && !content?.attachments?.length) throw Error('Missing content');
    return { id: node.post_id, url: node.permalink_url, permalink: node.permalink_url,
        publishTime: node.creation_time, text, author: actor,
        reactionCount: feedback?.reaction_count?.count, videoViewCount: feedback?.video_view_count,
        commentCount: feedback?.comments_count_summary_renderer?.feedback?.comment_rendering_instance?.comments?.total_count };
}

function parsePosts(html, target) {
    const $ = cheerio.load(html);
    if (/checkpoint|security check|log into facebook/i.test($('title').text())) throw Error('Unavailable page');
    const key = keyOf(target);
    const groups = new Map(), sorts = new Map(), edges = new Map();
    let feedId, page;
    function record(index, edge) {
        if (!Number.isSafeInteger(index) || index < 0 || edges.has(index)) throw Error('Invalid feed index');
        edges.set(index, edge);
    }
    // Only the group feed and its streamed fragments belong to this page. Highlights have separate cursors.
    for (const el of $('script[type="application/json"]').toArray()) {
        const source = $(el).text();
        if (!/group_feed|privacy_info|sorting_setting|group_member_profiles|__isProfile/.test(source)) continue;
        let root;
        try { root = JSON.parse(source); } catch { continue; }
        const stack = [root];
        while (stack.length) {
            const x = stack.pop();
            if (!x || typeof x !== 'object') continue;
            if (id(x.groupID) && x.sorting_setting) sorts.set(x.groupID, x.sorting_setting);
            if (id(x.id) && (x.group_feed || x.privacy_info || groupKey(x.url))) {
                const group = groups.get(x.id) || {};
                if (groupKey(x.url)) group.slug = groupKey(x.url);
                if (x.privacy_info?.label?.text) group.privacy = x.privacy_info.label.text;
                groups.set(x.id, group);
                if (x.group_feed) {
                    if (feedId && feedId !== x.id) throw Error('Ambiguous feed');
                    feedId = x.id;
                    x.group_feed.edges?.forEach((edge, i) => record(i, edge));
                    page = x.group_feed.page_info ?? page;
                }
            }
            const path = x.path;
            if (Array.isArray(path) && path[0] === 'group' && path[1] === 'group_feed') {
                if (path.length === 4 && path[2] === 'edges') record(path[3], x.data);
                if (path.length === 2 && x.data?.page_info) page = x.data.page_info;
            }
            for (const child of Object.values(x)) if (child && typeof child === 'object') stack.push(child);
        }
    }
    const group = groups.get(feedId);
    if (!group || (id(key) ? feedId !== key : group.slug !== key)) throw Error('Wrong group');
    if (group.privacy === 'Private') throw Object.assign(Error('Unavailable'), { statusCode: 404 });
    if (group.privacy !== 'Public' || sorts.get(feedId) !== target.sort_by ||
        typeof page?.has_next_page !== 'boolean' || (page.has_next_page && !validCursor(page.end_cursor))) {
        throw Error('Incomplete feed');
    }
    const posts = [];
    for (let i = 0; i < edges.size; i++) {
        const node = edges.get(i)?.node;
        if (node?.__typename !== 'GroupsSectionHeaderUnit') posts.push(story(node));
    }
    if (!posts.length) throw Error('No verified posts');
    return { posts, group_id: feedId, slug: group.slug, cursor: page.has_next_page ? page.end_cursor : null };
}

async function readPosts(target, proxy) {
    const { data, headers } = await axios.get('https://www.facebook.com/groups/' + keyOf(target) + '/', {
        params: { sorting_setting: target.sort_by }, httpsAgent: agentFor(proxy), proxy: false, maxRedirects: 0,
        signal: AbortSignal.timeout(9400), responseType: 'text', maxContentLength: 4 * 1024 * 1024,
        headers: { Accept: 'text/html', 'Accept-Language': 'en-US,en;q=0.9' }
    });
    if (!/^text\/html\b/i.test(headers['content-type'])) throw Error('Unexpected document');
    return parsePosts(data, target);
}

function normalize(raw, target, direct = false) {
    const key = keyOf(target);
    if ((!direct && raw?.success !== true) || raw?.error || !Array.isArray(raw?.posts) ||
        (raw.sort_by && raw.sort_by !== target.sort_by) || (id(key) && raw.group_id && raw.group_id !== key)) {
        throw Error('Invalid feed');
    }
    const cursor = raw.cursor ?? null;
    if ((cursor != null && (!validCursor(cursor) || cursor === target.cursor)) ||
        (raw.has_more != null && raw.has_more !== !!cursor) ||
        (!raw.posts.length && (direct || cursor || raw.message || raw.total > 0))) throw Error('Invalid pagination');
    const seen = new Set();
    let numeric = id(key) ? key : raw.group_id;
    for (const post of raw.posts) {
        const match = /^https:\/\/(?:www\.|m\.)?facebook\.com\/groups\/([\w.-]+)\/(?:posts|permalink)\/(\d+)\/?(?:[?#].*)?$/i.exec(post?.url);
        if (!match || !id(post.id) || match[2] !== post.id || seen.has(post.id) ||
            !Number.isSafeInteger(post.publishTime) || post.publishTime <= 0 ||
            [post.commentCount, post.reactionCount, post.videoViewCount].some(n => n != null && (!Number.isSafeInteger(n) || n < 0))) {
            throw Error('Invalid post');
        }
        const group = match[1].toLowerCase();
        if (id(group)) numeric ??= group;
        if (group !== key && group !== numeric && !(direct && group === raw.slug)) throw Error('Wrong group');
        seen.add(post.id);
    }
    const posts = raw.posts.map(post => ({
        id: post.id || "",
        text: post.text || null,
        url: post.url || "",
        permalink: post.permalink || "",
        publish_time: post.publishTime || null,
        stats: {
            reactions: post.reactionCount ?? null,
            comments: post.commentCount ?? null,
            video_views: post.videoViewCount ?? null
        },
        author: post.author ? {
            id: post.author.id || "",
            name: post.author.name || post.author.short_name || ""
        } : null,
        video_details: post.videoDetails ? {
            sd_url: post.videoDetails.sdUrl || null,
            hd_url: post.videoDetails.hdUrl || null,
            thumbnail_url: post.videoDetails.thumbnailUrl || null
        } : null,
        top_comments: Array.isArray(post.topComments) ? post.topComments.map(c => ({
            id: c.id || "",
            text: c.text || "",
            publish_time: c.publishTime || null,
            author: c.author ? {
                id: c.author.id || "",
                name: c.author.name || "",
                gender: c.author.gender || "UNKNOWN",
                url: c.author.url || null
            } : null
        })) : []
    }));
    const data = { target: target.group_id ? { group_id: target.group_id } : { url: target.url },
        sort_by: target.sort_by, cursor, has_more: !!cursor, total_returned: posts.length, posts };
    return { data, cached: !direct && (raw.cached === true || raw.cached_at != null),
        credits_charged: direct ? 1 : raw.credits_charged };
}

module.exports = { readPosts, parsePosts, normalize, validCursor };
