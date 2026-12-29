const id = value => typeof value === 'string' && /^[1-9]\d{0,19}$/.test(value);
const cursor = value => (typeof value === 'string' && /^\d{1,20}$/.test(value)) ||
    (Number.isSafeInteger(value) && value >= 0);

function normalize(raw, target, opaque = false) {
    if (raw?.success !== true || raw.error || !Array.isArray(raw.aweme_list) ||
        (raw.status_code != null && raw.status_code !== 0) || ![true, false, 0, 1].includes(raw.has_more)) {
        throw Error('Incomplete profile page');
    }
    const { has_more, max_cursor, min_cursor } = raw;
    if (!opaque && ((min_cursor != null && !cursor(min_cursor)) || (max_cursor != null && !cursor(max_cursor)) ||
        (has_more && (!cursor(max_cursor) || /^0+$/.test(String(max_cursor)) ||
            String(max_cursor) === target.max_cursor)))) throw Error('Invalid pagination');
    if (!raw.aweme_list.length && (raw.message || raw.status_msg || raw.total > 0)) throw Error('Unverified empty page');

    const seen = new Set(), aweme_list = [];
    for (const item of raw.aweme_list) {
        const author = item?.author;
        if (!id(item?.aweme_id) || (!id(author?.uid) && !(opaque && author?.uid == null)) || typeof author?.unique_id !== 'string' ||
            !author.unique_id) throw Error('Invalid identity');
        // Mixed feeds can include reposts. Never attribute those posts to the requested account.
        if ((target.handle && author.unique_id.toLowerCase() !== target.handle) ||
            (target.user_id && author.uid !== target.user_id) || seen.has(item.aweme_id)) continue;
        if (!item.statistics || (item.statistics.aweme_id != null && item.statistics.aweme_id !== item.aweme_id) ||
            (!item.video && !item.image_post_info?.images?.length)) throw Error('Incomplete post');
        seen.add(item.aweme_id);
        aweme_list.push(item);
    }
    if (raw.aweme_list.length && !aweme_list.length) throw Error('Unexpected account');
    const data = { has_more, max_cursor, min_cursor, status_code: raw.status_code, aweme_list };
    if (raw.status_msg === '') data.status_msg = '';
    return { data, cached: raw.cached === true || raw.cached_at != null, credits_charged: raw.credits_charged };
}

module.exports = { normalize };
