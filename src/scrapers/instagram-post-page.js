const cheerio = require('cheerio');
const { documentResults, validHandle } = require('./instagram-basic-browser');
const { normalize, validPost } = require('./instagram-post');

// A generic error screen, suggested post or missing script cannot confirm a 404.
function unavailablePage($, shortcode) {
    for (const script of $('script[type="application/json"]')) {
        const text = $(script).text();
        if (!text.includes('PolarisErrorRoute')) continue;
        let root;
        try { root = JSON.parse(text); } catch { continue; }
        const stack = [root];
        while (stack.length) {
            const item = stack.pop();
            if (!item || typeof item !== 'object') continue;
            if (Array.isArray(item)) {
                for (const child of item) stack.push(child);
                continue;
            }
            const route = item.initialRouteInfo?.route;
            const props = route?.rootView?.props;
            if (route?.canonicalRouteName === 'comet.igweb.PolarisErrorRoute' &&
                route.url === '/p/' + shortcode + '/' && props?.page_type === 'MEDIA' &&
                props.show_lox_redesigned_404_page === true) return true;
            stack.push(item.require, item.__bbox);
        }
    }
    return false;
}

function mediaNode(item) {
    const type = { 1: 'GraphImage', 2: 'GraphVideo', 8: 'GraphSidecar' }[item?.media_type];
    if (!type || ![1, 2, 8].includes(item.media_type)) return;
    const node = {
        __typename: type, id: item.pk, shortcode: item.code, is_video: item.media_type === 2,
        display_url: item.display_uri || item.image_versions2?.candidates?.[0]?.url
    };
    if (node.is_video) node.video_url = item.video_versions?.[0]?.url;
    if (item.original_width > 0 && item.original_height > 0) {
        node.dimensions = { width: item.original_width, height: item.original_height };
    }
    if (item.accessibility_caption !== undefined) node.accessibility_caption = item.accessibility_caption;
    return node;
}

// Return null only for an explicit media error for this shortcode. Undefined
// means an incomplete response and must still count against provider health.
function parsePostPage(html, shortcode, trim) {
    const $ = cheerio.load(html);
    if (unavailablePage($, shortcode)) return null;
    for (const result of documentResults($)) {
        const root = result.data?.xig_polaris_media;
        const post = root?.if_not_gated_logged_out;
        if (result.errors?.length || root?.code !== shortcode || root.gating_ruling ||
            post?.code !== shortcode || root.pk !== post.pk || post.user?.is_private !== false ||
            !validHandle(post.user.username) || (post.caption !== null && typeof post.caption?.text !== 'string')) continue;
        const media = mediaNode(post);
        if (!media) continue;
        media.owner = { username: post.user.username, is_private: false };
        if (typeof post.user.pk === 'string') media.owner.id = post.user.pk;
        for (const field of ['full_name', 'profile_pic_url', 'is_verified']) {
            if (post.user[field] !== undefined) media.owner[field] = post.user[field];
        }
        media.edge_media_to_caption = { edges: post.caption ? [{ node: { text: post.caption.text } }] : [] };
        if (Number.isSafeInteger(post.taken_at)) media.taken_at_timestamp = post.taken_at;
        if (Number.isSafeInteger(post.like_count) && post.like_count >= 0) media.edge_liked_by = { count: post.like_count };
        if (Number.isSafeInteger(post.comment_count) && post.comment_count >= 0) {
            media.edge_media_to_comment = { count: post.comment_count };
        }
        if (post.media_type === 8) {
            const items = post.carousel_media;
            if (!Array.isArray(items) || items.length < 2 || items.some(item => ![1, 2].includes(item?.media_type)) ||
                (post.carousel_media_count != null && items.length !== post.carousel_media_count)) continue;
            media.edge_sidecar_to_children = { edges: items.map(item => ({ node: mediaNode(item) })) };
        }
        if (validPost(media, shortcode)) return { xdt_shortcode_media: normalize(media, trim) };
    }
}

module.exports = { parsePostPage };
