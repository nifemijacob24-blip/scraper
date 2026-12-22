const { pagination } = require('./tiktok-search');

const text = value => typeof value === 'string' ? value : '';
function count(value) {
    if (typeof value === 'string' && /^\d+$/.test(value)) value = Number(value);
    return Number.isSafeInteger(value) && value >= 0 ? value : null;
}

function userRow(row) {
    const u = row?.user_info ?? row;
    const uid = Number.isSafeInteger(u?.uid) ? String(u.uid) : text(u?.uid);
    const handle = text(u?.unique_id);
    if (!/^[1-9]\d{0,24}$/.test(uid) || !/^[\w.]{1,30}$/.test(handle)) throw Error('Incomplete user');
    const avatar = u.avatar_medium ?? u.avatar_thumb;
    return {
        uid, sec_uid: text(u.sec_uid), handle, nickname: text(u.nickname), bio: text(u.signature),
        follower_count: count(u.follower_count), following_count: count(u.following_count),
        video_count: count(u.aweme_count), total_likes: count(u.total_favorited),
        is_verified: u.custom_verify == null && u.enterprise_verify_reason == null && u.is_verified == null
            ? null : !!(u.custom_verify || u.enterprise_verify_reason || u.is_verified === true),
        is_private: u.is_private_account == null ? null : [true, 1, '1'].includes(u.is_private_account),
        avatar_url: text(avatar?.url_list?.[0] ?? avatar?.[0]?.url ?? avatar?.url ?? avatar)
    };
}

function normalize(raw, target) {
    const rows = raw?.user_list ?? raw?.users;
    const page = pagination(raw, target, rows);
    const seen = new Set(), users = [];
    for (const row of rows) {
        const user = userRow(row);
        if (!seen.has(user.uid)) users.push(user);
        seen.add(user.uid);
    }
    return { data: { ...page, users }, cached: raw.cached === true || raw.cached_at != null,
        credits_charged: raw.credits_charged };
}

module.exports = { normalize };
