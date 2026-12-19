const { createProfileParser } = require('./instagram-full-profile');
const { validHandle } = require('./instagram-basic-browser');

const prefix = 'ig-posts-v1:';
const validCode = value => typeof value === 'string' && /^[a-zA-Z0-9_-]{1,32}$/.test(value);

// The public web cursor is not a valid ScrapeCreators v2 next_max_id.
// Carry only public identifiers so a different app instance can resume the page.
function parseContinuation(cursor, handle) {
    if (!cursor?.startsWith(prefix)) return null;
    const [name, id, ...codes] = cursor.slice(prefix.length).split(':');
    if (name !== handle || !/^[1-9]\d{0,19}$/.test(id) || codes.length < 1 ||
        codes.length > 24 || !codes.every(validCode)) {
        throw Object.assign(new Error('Invalid post cursor.'), { statusCode: 400 });
    }
    return { id, codes };
}

function publicPost(node, user, trim) {
    const pk = String(node?.pk ?? node?.id);
    const code = node?.code ?? node?.shortcode;
    if (!/^\d+$/.test(pk) || !validCode(code)) return;
    const media_type = node.media_type ?? ({ GraphImage: 1, GraphVideo: 2, GraphSidecar: 8 })[node.__typename];
    const display_uri = node.display_uri ?? node.display_url;
    const owner = node.user ?? node.owner;
    const username = validHandle(owner?.username) ? owner.username : user.username;
    const author = username.toLowerCase() === user.username.toLowerCase() ? user : { username };
    const caption = node.caption?.text ?? node.edge_media_to_caption?.edges?.[0]?.node?.text;
    const post = {
        pk, id: author.pk ? pk + '_' + author.pk : pk, code, media_type,
        url: 'https://www.instagram.com/' + username + '/p/' + code + '/',
        user: author, display_uri,
        caption: typeof caption === 'string' ? { text: caption } : null
    };
    if (display_uri) post.image_versions2 = { candidates: [{ url: display_uri }] };
    if (node.taken_at_timestamp != null) post.taken_at = node.taken_at_timestamp;
    if (node.edge_liked_by?.count != null) post.like_count = node.edge_liked_by.count;
    if (node.edge_media_to_comment?.count != null) post.comment_count = node.edge_media_to_comment.count;
    for (const field of ['taken_at', 'like_count', 'comment_count', 'play_count', 'product_type',
        'carousel_media_count', 'video_versions', 'original_width', 'original_height']) {
        if (node[field] != null) post[field] = node[field];
    }
    if (!trim) {
        post.accessibility_caption = node.accessibility_caption;
        post.owner = author;
    }
    return post;
}

function formatTimeline(profile, timeline, trim) {
    const { id, pk, username, full_name, profile_pic_url, is_verified, is_private } = profile;
    const user = { id, pk, username, full_name, profile_pic_url, is_verified, is_private };
    if (is_private) return { user, posts: [] };
    const posts = (timeline?.edges ?? []).map(edge => publicPost(edge?.node, user, trim));
    if (posts.some(post => !post) || new Set(posts.map(post => post.code)).size !== posts.length) return;
    const has_more = timeline?.page_info?.has_next_page ?? (profile.media_count > posts.length);
    if (has_more && (!posts.length || posts.length > 24)) return;
    const next_cursor = has_more
        ? prefix + [username.toLowerCase(), id, ...posts.map(post => post.code)].join(':') : null;
    return { user, posts, post_count: posts.length, has_more, next_cursor };
}

function createPostsParser(handle, trim) {
    return createProfileParser(handle, trim, formatTimeline);
}

module.exports = { createPostsParser, parseContinuation };
