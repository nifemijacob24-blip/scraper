const cheerio = require('cheerio');
const { validHandle, documentResults, fillPostCount, extractProfile } = require('./instagram-basic-browser');

function parseHandle(input) {
    if (typeof input !== 'string') return;
    const match = input.trim().match(/^(?:(?:https?:\/\/)?(?:www\.|m\.)?instagram\.com\/)?@?([a-z0-9_.]+)\/?(?:[?#].*)?$/i);
    if (match && validHandle(match[1])) return match[1].toLowerCase();
}

function mapPost({ node } = {}, trim) {
    if (!node) return;
    const id = String(node.pk ?? node.id);
    const shortcode = node.code ?? node.shortcode;
    if (!/^\d+$/.test(id) || !shortcode) return;
    const post = {
        id, shortcode,
        __typename: ({ 1: 'GraphImage', 2: 'GraphVideo', 8: 'GraphSidecar' })[node.media_type] ?? node.__typename,
        display_url: node.display_uri ?? node.display_url,
        is_video: node.is_video ?? (node.media_type === 2),
        edge_media_to_caption: node.edge_media_to_caption ?? {
            edges: node.caption?.text ? [{ node: { text: node.caption.text } }] : []
        }
    };
    for (const field of ['taken_at_timestamp', 'edge_liked_by', 'edge_media_to_comment',
        'video_view_count', 'video_url', 'dimensions', 'thumbnail_src']) {
        if (node[field] !== undefined) post[field] = node[field];
    }
    if (!trim) {
        post.accessibility_caption = node.accessibility_caption;
        post.product_type = node.product_type;
        post.carousel_media_count = node.carousel_media_count;
    }
    return { node: post };
}

// Relay may deliver account metadata and the timeline in separate responses.
function createProfileParser(handle, trim, formatTimeline) {
    const timelines = new Map();
    let profile, description;
    function collect(json) {
        const data = json?.data;
        const root = data?.xig_user_by_username ?? data?.user ??
            data?.xdt_api__v1__users__web_profile_info?.user ?? json?.graphql?.user ?? json?.user;
        const id = String(root?.pk ?? root?.id);
        if (!/^[1-9]\d{0,19}$/.test(id) || (root.username && root.username.toLowerCase() !== handle)) return;
        const timeline = root.polaris_ordered_timeline_connection ?? root.edge_owner_to_timeline_media;
        if (Array.isArray(timeline?.edges)) timelines.set(id, timeline);
        const metadata = extractProfile(json, id, handle);
        if (metadata) profile = metadata;
    }

    function result() {
        if (!profile) return;
        const timeline = timelines.get(profile.id);
        const count = timeline?.count ?? profile.media_count;
        if (!profile.is_private && !timeline?.edges.length && count !== 0) return;
        if (formatTimeline) return formatTimeline(profile, timeline, trim);
        const edges = profile.is_private ? [] : (timeline?.edges || []).map(edge => mapPost(edge, trim)).filter(Boolean);
        if (!profile.is_private && timeline?.edges.length && !edges.length) return;
        const page_info = profile.is_private ? null : timeline?.page_info;
        const { pk, follower_count, following_count, media_count, ...user } = profile;
        user.edge_followed_by = { count: follower_count };
        user.edge_follow = { count: following_count };
        user.edge_owner_to_timeline_media = {
            count, edges,
            page_info: { has_next_page: page_info?.has_next_page ?? false, end_cursor: page_info?.end_cursor ?? null }
        };
        if (trim) {
            for (const field of ['linked_fb_info', 'account_badges', 'latest_reel_media', 'is_unpublished',
                'show_text_post_app_badge', 'text_post_app_badge_label']) delete user[field];
        }
        return { user, cursor: page_info?.end_cursor ?? null };
    }

    return {
        fromHtml(html) {
            const $ = cheerio.load(html);
            for (const json of documentResults($)) collect(json);
            description = $('meta[property="og:description"]').attr('content');
            if (profile) fillPostCount(description, profile, handle);
            return result();
        },
        fromJson(json) {
            collect(json);
            if (profile) fillPostCount(description, profile, handle);
            return result();
        }
    };
}

module.exports = { createProfileParser, parseHandle };
