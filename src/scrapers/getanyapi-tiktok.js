const { validCursor } = require('./tiktok-search');
const { normalize: normalizeFollowers } = require('./tiktok-followers');

function check(value) {
    if (!value) throw Error('Incomplete TikTok result');
}

function video(v) {
    const handle = v.authorHandle ?? v.author;
    check(typeof handle === 'string' && /^[\w.]{1,30}$/.test(handle));
    if (v.url) {
        const match = new URL(v.url).pathname.match(/^\/@([^/]+)\/(?:video|photo)\/(\d+)/);
        if (match) check(match[1].toLowerCase() === handle.toLowerCase() && match[2] === v.id);
    }
    return {
        aweme_id: v.id, desc: v.caption, create_time: v.createdUtc, is_top: v.isPinned,
        author: { uid: v.authorUserId, unique_id: handle, nickname: v.authorName, avatar_medium: v.authorImage },
        statistics: { aweme_id: v.id, play_count: v.views, digg_count: v.likes, share_count: v.shares,
            comment_count: v.comments, collect_count: v.saves },
        video: { duration: v.durationSeconds == null ? null : Math.round(v.durationSeconds * 1000),
            cover: v.image, play_addr: v.videoUrl }
    };
}

function user(u) {
    return { uid: u.userId ?? u.id, unique_id: u.handle ?? u.username, nickname: u.nickname ?? u.displayName,
        sec_uid: u.secUid, signature: u.bio, avatar_thumb: u.avatarUrl, follower_count: u.followerCount ?? u.followers,
        following_count: u.followingCount ?? u.following, aweme_count: u.videoCount ?? u.videos,
        total_favorited: u.likeCount ?? u.likes, region: u.region, is_verified: u.verified, is_private_account: u.private };
}

const days = { 'all-time': 0, yesterday: 1, 'this-week': 7, 'this-month': 30, 'last-3-months': 90, 'last-6-months': 180 };
const cursorOf = value => value === '0' ? undefined : value;

function feed(data, rows) {
    const cursor = data.nextCursor ?? null;
    check(Array.isArray(rows) && (!cursor || (rows.length && validCursor(cursor))));
    return { has_more: !!cursor, cursor };
}

function connections(kind) {
    return {
        sku: 'tiktok.' + kind, eligible: t => !!t.handle && !t.user_id,
        input: t => ({ handle: t.handle, cursor: cursorOf(t.min_time),
            requireFields: kind === 'following' ? ['nextCursor'] : undefined }),
        map(d) {
            const rows = d[kind];
            const { cursor, has_more } = feed(d, rows);
            return { followers: rows.map(user), has_more, min_time: cursor, next_page_token: cursor, total: d.total };
        },
        convert(raw, target) {
            const followers = normalizeFollowers(raw, target, true);
            if (kind === 'following') {
                followers.data.followings = followers.data.followers;
                delete followers.data.followers;
            }
            return followers;
        }
    };
}

module.exports = {
    '/v1/tiktok/search/keyword': {
        sku: 'tiktok.search_keyword', eligible: t => !t.region,
        input: t => ({ query: t.query, datePosted: days[t.date_posted], sortBy: t.sort_by, cursor: t.cursor,
            requireFields: ['nextCursor'] }),
        map: d => ({ ...feed(d, d.videos), search_item_list: d.videos.map(v => ({ aweme_info: video(v) })) })
    },
    '/v1/tiktok/search/users': {
        sku: 'tiktok.search_users', input: t => ({ query: t.query, cursor: t.cursor }),
        map: d => ({ ...feed(d, d.users), users: d.users.map(user) })
    },
    '/v1/tiktok/user/followers': connections('followers'),
    '/v1/tiktok/user/following': connections('following'),
    '/v1/tiktok/video/comments': {
        sku: 'tiktok.video_comments', input: t => ({ url: t.url, cursor: cursorOf(t.cursor) }),
        map: d => ({ ...feed(d, d.comments), comments: d.comments.map(c => ({
            cid: c.id, aweme_id: c.videoId, text: c.text, create_time: c.createdUtc, digg_count: c.likes,
            reply_comment_total: c.replies, comment_language: c.language,
            user: { uid: c.authorUserId, nickname: c.authorName, unique_id: c.author, avatar_thumb: c.authorImage }
        })) }),
        convert: (raw, t) => require('./tiktok-comments').normalize(raw, t, true)
    },
    '/v1/tiktok/profile/videos': {
        sku: 'tiktok.profile_videos',
        eligible: t => !!t.handle && !t.user_id && !t.region && t.sort_by !== 'popular' && t.include_pinned !== 'false',
        input: t => ({ handle: t.handle, cursor: cursorOf(t.max_cursor) }),
        map: d => ({ ...feed(d, d.videos), max_cursor: d.nextCursor ?? null, min_cursor: null,
            status_code: 0, aweme_list: d.videos.map(video) }),
        convert: (raw, t) => require('./tiktok-profile-videos').normalize(raw, t, true)
    },
    '/v1/tiktok/profile/region': {
        sku: 'tiktok.profile_region', input: t => ({ handle: t.handle }),
        map: d => ({ handle: d.handle, profile_url: d.profileUrl, region: d.region })
    }
};
