const fields = ['sec_uid', 'unique_id', 'nickname', 'signature', 'language', 'region', 'avatar_uri',
    'custom_verify', 'enterprise_verify_reason', 'create_time', 'follower_count', 'following_count',
    'aweme_count', 'total_favorited', 'favoriting_count', 'is_private_account', 'is_verified'];

function follower(row) {
    const uid = Number.isSafeInteger(row?.uid) ? String(row.uid) : row?.uid;
    if (typeof uid !== 'string' || !/^[1-9]\d{0,19}$/.test(uid) ||
        typeof row.unique_id !== 'string' || !/^[\w.]{1,30}$/.test(row.unique_id)) throw Error('Invalid follower');
    const result = { uid };
    for (const key of fields) {
        if (['string', 'boolean', 'number'].includes(typeof row[key])) result[key] = row[key];
    }
    for (const key of ['avatar_medium', 'avatar_thumb', 'avatar_larger', 'avatar_168x168', 'avatar_300x300']) {
        const avatar = row[key];
        if (typeof avatar === 'string') result[key] = avatar;
        else if (Array.isArray(avatar?.url_list)) {
            const { uri, width, height } = avatar;
            result[key] = { uri, width, height, url_list: avatar.url_list.filter(url => typeof url === 'string') };
        }
    }
    return result;
}

function number(value) {
    if (value == null) return null;
    if (typeof value === 'string' && /^\d+$/.test(value)) value = Number(value);
    if (!Number.isSafeInteger(value) || value < 0) throw Error('Invalid page metadata');
    return value;
}

function normalize(raw, target, opaque = false) {
    if (raw?.success !== true || raw.error || !Array.isArray(raw.followers) ||
        (raw.status_code != null && raw.status_code !== 0) ||
        (target.handle && raw.handle != null && raw.handle !== target.handle) ||
        (target.user_id && raw.user_id != null && String(raw.user_id) !== target.user_id)) throw Error('Invalid page');
    const min_time = opaque ? raw.min_time : number(raw.min_time), max_time = number(raw.max_time), total = number(raw.total);
    const flag = raw.has_more;
    if (flag == null && min_time == null) throw Error('Missing pagination');
    if (flag != null && ![0, 1, true, false, '0', '1'].includes(flag)) throw Error('Invalid pagination');
    const has_more = flag == null ? min_time > 0 && raw.followers.length > 0 : Number(flag) === 1;
    if (!opaque && has_more && (!min_time || min_time > 9999999999 ||
        (Number(target.min_time) > 0 && min_time >= Number(target.min_time)))) throw Error('Stalled pagination');
    if (!raw.followers.length && (has_more || raw.message || (!Number(target.min_time) && total !== 0 && !(opaque && total == null)))) {
        throw Error('Unverified empty list');
    }
    const seen = new Set(), followers = [];
    for (const row of raw.followers) {
        const item = follower(row);
        if (!seen.has(item.uid)) followers.push(item);
        seen.add(item.uid);
    }
    const next_page_token = has_more && typeof raw.next_page_token === 'string' ? raw.next_page_token : null;
    return { data: { has_more, min_time, max_time, total, next_page_token, followers },
        cached: raw.cached === true || raw.cached_at != null, credits_charged: raw.credits_charged };
}

module.exports = { normalize };
