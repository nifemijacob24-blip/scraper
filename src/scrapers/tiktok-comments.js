const numeric = value => Number.isSafeInteger(value) && value >= 0;
const validId = value => typeof value === 'string' && /^[1-9]\d{0,19}$/.test(value);
const pick = (row, keys) => Object.fromEntries(keys.filter(key =>
    ['string', 'boolean', 'number'].includes(typeof row[key])).map(key => [key, row[key]]));

function normalize(raw, target, opaque = false) {
    if (!Array.isArray(raw?.comments) || raw.error || raw.success !== true ||
        (raw.status_code != null && raw.status_code !== 0) || ![true, false, 0, 1].includes(raw.has_more)) {
        throw Error('Missing comment page');
    }
    const cursor = raw.cursor ?? null, more = !!raw.has_more;
    if ((!opaque && ((cursor !== null && !numeric(cursor)) || (more && !(cursor > Number(target.cursor))))) ||
        (raw.total != null && !numeric(raw.total)) ||
        (!raw.comments.length && (more || raw.message || (!opaque && target.cursor === '0' && raw.total !== 0)))) {
        throw Error('Invalid pagination');
    }
    const seen = new Set(), comments = [];
    let videoId = target.id;
    for (const c of raw.comments) {
        if (!validId(c?.cid) || typeof c.text !== 'string' || (!validId(c.user?.uid) &&
            !(opaque && c.user?.uid == null && typeof c.user?.unique_id === 'string' && c.user.unique_id.trim())) ||
            (c.aweme_id != null && (!validId(c.aweme_id) || (videoId && c.aweme_id !== videoId)))) {
            throw Error('Invalid comment');
        }
        videoId ??= c.aweme_id;
        if (seen.has(c.cid)) continue;
        seen.add(c.cid);
        const item = pick(c, ['cid', 'aweme_id', 'text', 'create_time', 'digg_count', 'reply_comment_total',
            'reply_id', 'reply_to_reply_id', 'comment_language', 'author_pin', 'is_author_digged']);
        item.user = pick(c.user, ['uid', 'sec_uid', 'unique_id', 'nickname']);
        if (target.trim !== 'true') {
            Object.assign(item, pick(c, ['status', 'stick_position', 'is_comment_translatable', 'collect_stat']));
            Object.assign(item.user, pick(c.user, ['signature', 'verified', 'custom_verify', 'is_verified']));
        }
        const avatar = c.user.avatar_thumb;
        if (typeof avatar === 'string') item.user.avatar_thumb = avatar;
        else if (Array.isArray(avatar?.url_list)) item.user.avatar_thumb = {
            ...pick(avatar, ['uri', 'width', 'height']), url_list: avatar.url_list.filter(u => typeof u === 'string')
        };
        comments.push(item);
    }
    return { data: { has_more: raw.has_more, cursor, total: raw.total ?? null, comments },
        cached: raw.cached === true || raw.cached_at != null,
        credits_charged: raw.credits_charged };
}

module.exports = { normalize };
