const { validCursor, pagination } = require('./tiktok-search');
const text = value => typeof value === 'string' ? value : '';
const media = value => text(value?.url_list?.[0] ?? value);
function id(value) {
    if (Number.isSafeInteger(value)) value = String(value);
    if (typeof value !== 'string' || !/^[1-9]\d{0,24}$/.test(value)) throw Error('Invalid ID');
    return value;
}
function count(value) {
    if (typeof value === 'string' && /^\d+$/.test(value)) value = Number(value);
    return Number.isSafeInteger(value) && value >= 0 ? value : null;
}

function videoRow(v) {
    const author = v?.author, stats = v?.statistics ?? v?.stats, video = v?.video;
    const handle = text(author?.unique_id ?? author?.uniqueId ?? author?.handle);
    if (!/^[\w.]{1,30}$/.test(handle) || !stats || !video) throw Error('Incomplete video');
    const videoId = id(v.aweme_id ?? v.id_str ?? stats.aweme_id ?? v.id);
    const views = count(stats.play_count ?? stats.playCount);
    const likes = count(stats.digg_count ?? stats.diggCount);
    if (views == null && likes == null) throw Error('Missing statistics');
    const uid = author.uid ?? author.id;
    return {
        id: videoId, desc: text(v.desc), create_time: count(v.create_time ?? v.createTime),
        url: 'https://www.tiktok.com/@' + handle + '/video/' + videoId,
        author: { uid: uid == null ? '' : id(uid), handle, nickname: text(author.nickname ?? author.nick_name),
            avatar_url: media(author.avatar_medium ?? author.avatarMedium) || media(author.avatar_thumb ?? author.avatarThumb) },
        stats: { views, likes, comments: count(stats.comment_count ?? stats.commentCount),
            shares: count(stats.share_count ?? stats.shareCount), saves: count(stats.collect_count ?? stats.collectCount) },
        video_data: { duration: count(video.duration), cover_url: media(video.cover),
            play_url: media(video.download_addr ?? video.downloadAddr) || media(video.play_addr ?? video.playAddr) }
    };
}

function normalize(raw, target) {
    const rows = raw?.search_item_list;
    const { cursor, has_more } = pagination(raw, target, rows);
    const seen = new Set(), videos = [];
    for (const row of rows) {
        const video = videoRow(row?.aweme_info);
        if (!seen.has(video.id)) videos.push(video);
        seen.add(video.id);
    }
    return { data: { videos, cursor, has_more },
        cached: raw.cached === true || raw.cached_at != null,
        credits_charged: raw.credits_charged };
}

module.exports = { normalize, validCursor };
