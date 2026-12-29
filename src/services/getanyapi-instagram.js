const { apiKey, check, session } = require('./getanyapi');
const { validHandle } = require('../scrapers/instagram-basic-browser');

async function search(query, key) {
    const call = session(key);
    const data = await call.run('instagram.search', { query, type: 'user', limit: 20 });
    check(Array.isArray(data.items));
    const users = data.items.map(u => {
        check(validHandle(u.handle) && typeof u.id === 'string' && /^\d+$/.test(u.id));
        return { id: u.id, pk: u.id, username: u.handle, full_name: u.name, biography: u.bio,
            profile_pic_url: u.image, is_verified: u.verified, follower_count: u.followers,
            following_count: u.following, media_count: u.postsCount };
    });
    return call.finish({ users, hashtags: [], places: [], keywords: [] });
}

async function tagged(userId, cursor, key) {
    const call = session(key);
    // The tagged operation accepts only handles. Bind the ID before asking for the feed.
    const account = await call.run('instagram.basic_profile', { userId });
    check(account.userId === userId && validHandle(account.handle));
    if (account.private === true) throw Object.assign(Error('Unavailable'), { statusCode: 404 });
    const data = await call.run('instagram.tagged_posts', { handle: account.handle, cursor });
    check(Array.isArray(data.posts) && (cursor || data.posts.length || data.totalCount === 0));
    const posts = data.posts.map(row => {
        const match = row.url?.match(/^https:\/\/(?:www\.)?instagram\.com\/(?:[\w.]+\/)?(?:p|reel|tv)\/([\w-]+)\/?(?:[?#].*)?$/i);
        check(match && row.id && validHandle(row.author));
        return { code: match[1], id: row.id, pk: row.id.split('_')[0], url: row.url,
            user: { username: row.author, profile_pic_url: row.avatarUrl, full_name: row.displayName, is_verified: row.verified },
            caption: { text: row.caption }, taken_at: row.createdUtc, like_count: row.likes, comment_count: row.comments,
            play_count: row.views, product_type: row.productType, media: row.media?.map(m =>
                ({ type: m.type, url: m.url, videoUrl: m.videoUrl, width: m.width, height: m.height })) };
    });
    return call.finish({ posts, cursor: data.nextCursor, has_more: !!data.nextCursor });
}

function comment(row) {
    check(typeof row.id === 'string' && /^[1-9]\d{0,19}$/.test(row.id) && validHandle(row.author) &&
        typeof row.text === 'string' && Number.isFinite(row.createdUtc));
    return { id: row.id, text: row.text, created_at: new Date(row.createdUtc * 1000).toISOString(),
        comment_like_count: row.likes ?? null, child_comment_count: row.replies ?? null,
        user: { id: row.userId, pk: row.userId, username: row.author, profile_pic_url: row.avatarUrl,
            is_verified: row.verified } };
}

async function comments({ shortcode, cursor, includeReplies }, key) {
    const call = session(key);
    const url = 'https://www.instagram.com/p/' + shortcode + '/';
    const data = await call.run('instagram.post_comments', { url, cursor,
        requireFields: includeReplies ? ['replies'] : undefined });
    check(Array.isArray(data.comments));
    const rows = data.comments.map(comment);
    check(new Set(rows.map(c => c.id)).size === rows.length);
    if (includeReplies) {
        // Limit simultaneous child requests and share the original deadline.
        for (let i = 0; i < rows.length; i += 2) {
            await Promise.all(rows.slice(i, i + 2).map(async row => {
                const page = row.child_comment_count === 0 ? { comments: [] } :
                    await call.run('instagram.comment_replies', { url, commentId: row.id });
                check(Array.isArray(page.comments) && (page.comments.length || !page.nextCursor));
                row.replies = page.comments.map(comment);
                row.has_more_replies = !!page.nextCursor;
                row.replies_cursor = page.nextCursor ?? null;
            }));
        }
    }
    return call.finish({ comments: rows, cursor: data.nextCursor ?? null });
}

module.exports = { search, tagged, comments, apiKey };
