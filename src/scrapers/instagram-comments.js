const cheerio = require('cheerio');
const { documentResults, validHandle } = require('./instagram-basic-browser');
const { validCursor } = require('./instagram-pagination');

const prefix = 'ig-comments-v1:';
const validId = id => typeof id === 'string' && /^[1-9]\d{0,19}$/.test(id);

// The public page and managed API have different cursors. Keep the public IDs
// in the continuation so any instance can locate the boundary without storage.
function publicBoundary(cursor, shortcode, includeReplies) {
    if (!cursor?.startsWith(prefix)) return null;
    const [code, ...ids] = cursor.slice(prefix.length).split(':');
    if (includeReplies || code !== shortcode || !ids.length || ids.length > 50 ||
        !ids.every(validId) || new Set(ids).size !== ids.length) {
        throw Object.assign(Error('Invalid comment cursor.'), { statusCode: 400 });
    }
    return ids;
}

function publicComment(node) {
    const owner = node?.user;
    if (!validId(node?.pk) || node.is_covered || node.restricted_status || node.parent_comment_id ||
        typeof node.text !== 'string' || !validHandle(owner?.username) || !validId(owner.pk) ||
        !Number.isSafeInteger(node.created_at) || node.created_at <= 0 || node.created_at > 8640000000000) return;
    return {
        id: node.pk, text: node.text, created_at: new Date(node.created_at * 1000).toISOString(),
        comment_like_count: node.comment_like_count ?? null, child_comment_count: node.child_comment_count ?? null,
        user: { id: owner.pk, pk: owner.pk, username: owner.username, is_verified: owner.is_verified ?? null,
            profile_pic_url: owner.profile_pic_url ?? null, is_unpublished: owner.is_unpublished ?? null }
    };
}

function parsePublicComments(html, shortcode) {
    for (const result of documentResults(cheerio.load(html))) {
        const media = result.data?.xig_polaris_media;
        const post = media?.if_not_gated_logged_out;
        const connection = media?.comments_connection;
        const more = connection?.page_info?.has_next_page;
        if (result.errors?.length || media?.code !== shortcode || media.gating_ruling ||
            post?.code !== shortcode || !validId(media.pk) || post.pk !== media.pk || post.user?.is_private !== false ||
            !Array.isArray(connection?.edges) || typeof more !== 'boolean' ||
            connection.geoblocked_comment_notices?.length) continue;
        const comments = connection.edges.map(edge => publicComment(edge?.node));
        if (comments.some(row => !row) || new Set(comments.map(row => row.id)).size !== comments.length ||
            (!comments.length && post.comment_count !== 0) ||
            (comments.length && post.comment_count === 0) ||
            (more && (!comments.length || comments.length > 50 || !validCursor(connection.page_info.end_cursor)))) continue;
        const cursor = more ? prefix + [shortcode, ...comments.map(row => row.id)].join(':') : null;
        return { comments, cursor };
    }
}

function invalidPage() {
    return Object.assign(Error('Incomplete comments page.'), { statusCode: 502 });
}

function validateRows(rows, replies) {
    if (!Array.isArray(rows)) throw invalidPage();
    const ids = new Set();
    for (const row of rows) {
        if (!validId(row?.id) || ids.has(row.id) || typeof row.text !== 'string') throw invalidPage();
        ids.add(row.id);
        if (replies) {
            validateRows(row.replies, false);
            if (row.has_more_replies && !validCursor(row.replies_cursor)) throw invalidPage();
        }
    }
}

function parseManagedComments(payload, cursor, includeReplies) {
    if (payload?.success !== true || payload.error || payload.data?.error || payload.data?.success === false) {
        throw invalidPage();
    }
    const comments = payload.comments ?? payload.data?.comments;
    const next = payload.cursor ?? payload.data?.cursor ?? null;
    validateRows(comments, includeReplies);
    if ((next !== null && (!validCursor(next) || next === cursor || next.startsWith(prefix))) ||
        ((payload.has_more ?? payload.data?.has_more) === true && !next) ||
        (!comments.length && (next || payload.message || payload.data?.message ||
            (!cursor && (payload.comment_count ?? payload.data?.comment_count) > 0)))) throw invalidPage();
    return { comments, cursor: next };
}

module.exports = { publicBoundary, parsePublicComments, parseManagedComments };
