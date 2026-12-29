const { results, documentFor, checkProfile, validate, result, id, count, facebook } = require('./facebook-public');
const { validCursor } = require('./facebook-group-posts');

function story(node, owner) {
    if (node?.__typename !== 'Story' || node.actors?.[0]?.id !== owner) throw Error('Wrong author');
    if (node.privacy_scope?.description === 'Private') throw Object.assign(Error('Unavailable'), { statusCode: 404 });
    const content = node.comet_sections?.content?.story;
    const feedback = node.comet_sections?.feedback?.story?.story_ufi_container?.story?.feedback_context
        ?.feedback_target_with_context?.comet_ufi_summary_and_actions_renderer?.feedback;
    const media = (content?.attachments || node.attachments)?.[0]?.styles?.attachment?.media;
    const links = media?.videoDeliveryLegacyFields;
    const text = content?.message?.text || content?.comet_sections?.message?.story?.message?.text || node.message?.text;
    if (!text && !media && !node.attachments?.length) throw Error('Missing content');
    return { id: node.post_id, text, url: node.permalink_url, permalink: node.permalink_url,
        author: node.actors[0], publishTime: node.creation_time,
        reactionCount: feedback?.reaction_count?.count, videoViewCount: feedback?.video_view_count,
        commentCount: feedback?.comments_count_summary_renderer?.feedback?.comment_rendering_instance?.comments?.total_count,
        videoDetails: media?.__typename === 'Video' ? { sdUrl: links?.browser_native_sd_url,
            hdUrl: links?.browser_native_hd_url, thumbnailUrl: media.first_frame_thumbnail || media.preferred_thumbnail?.image?.uri } : null };
}

function parsePosts(html, target) {
    let header, owner, page;
    const edges = new Map();
    for (const { data, path } of results(html)) {
        const user = data.user;
        if (user?.profile_header_renderer?.user) header = user.profile_header_renderer.user;
        const feed = user?.timeline_list_feed_units;
        if (feed) {
            owner = user.id;
            feed.edges.forEach((edge, index) => edges.set(index, edge));
            page = feed.page_info ?? page;
        }
        if (path?.[0] !== 'user' || path[1] !== 'timeline_list_feed_units') continue;
        if (path.length === 2 && data.page_info) page = data.page_info;
        if (path.length === 4 && path[2] === 'edges' && Number.isInteger(path[3])) edges.set(path[3], data);
    }
    checkProfile(header, target);
    if (owner !== header.id || !edges.size || typeof page?.has_next_page !== 'boolean') throw Error('Missing timeline');
    const posts = Array.from({ length: edges.size }, (_, index) => story(edges.get(index)?.node, owner));
    return { posts, cursor: page.has_next_page ? page.end_cursor : null, has_more: page.has_next_page };
}

async function readPosts(target, proxy) {
    const url = target.pageId ? 'https://www.facebook.com/' + target.pageId : target.url;
    return parsePosts(await documentFor(url + '/', proxy), target);
}

function normalize(raw, target, direct = false) {
    validate(raw, direct);
    const cursor = raw.cursor ?? null;
    if (!Array.isArray(raw.posts) || (!raw.posts.length && (direct || cursor || raw.message)) ||
        (cursor !== null && (!validCursor(cursor) || cursor === target.cursor)) ||
        (raw.has_more != null && raw.has_more !== !!cursor)) throw Error('Invalid timeline');
    const seen = new Set();
    for (const post of raw.posts) {
        if (!id(post?.id) || seen.has(post.id) || !facebook(post.url) || (post.permalink && !facebook(post.permalink)) ||
            !Number.isSafeInteger(post.publishTime) || post.publishTime <= 0 ||
            (raw.pageId && target.pageId && String(raw.pageId) !== target.pageId) ||
            [post.reactionCount, post.commentCount, post.videoViewCount].some(n => n != null && !count(n))) {
            throw Error('Invalid profile post');
        }
        seen.add(post.id);
    }
    const posts = raw.posts.map(post => ({
        id: post.id || "",
        text: post.text || "",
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
                url: c.author.url || null
            } : null
        })) : []
    }));
    return result(raw, { target: target.pageId ? { page_id: target.pageId } : { url: target.url },
        cursor, has_more: !!cursor, total_returned: posts.length, posts }, direct);
}

module.exports = { parsePosts, readPosts, normalize };
