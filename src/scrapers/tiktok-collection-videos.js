const validId = id => typeof id === 'string' && /^[1-9]\d{0,19}$/.test(id);
const validCursor = value => typeof value === 'string' && /^[^\s\x00-\x1f\x7f]{1,512}$/.test(value);

function normalize(raw, target) {
    if (raw?.success !== true || raw.error || raw.status_code !== 0 || raw.status_msg ||
        raw.collection_id !== target.collection_id || !Array.isArray(raw.videos) ||
        ![true, false, 1, 0].includes(raw.has_more)) throw Error('Invalid collection');
    const { collection_id, has_more, max_cursor, videos } = raw;
    const cursor = Number.isSafeInteger(max_cursor) && max_cursor >= 0 ? String(max_cursor) : max_cursor;
    if ((cursor != null && !validCursor(cursor)) ||
        (has_more && (!videos.length || !cursor || cursor === target.cursor || cursor === '0')) ||
        (!videos.length && (raw.message || raw.total > 0))) throw Error('Invalid collection page');
    const seen = new Set();
    for (const item of videos) {
        if (!validId(item?.id) || seen.has(item.id) || !validId(item.author?.id) ||
            !item.author.uniqueId || !item.stats || (!item.video && !item.imagePost?.images?.length)) {
            throw Error('Invalid collection video');
        }
        seen.add(item.id);
    }
    const data = { collection_id, has_more, max_cursor, status_code: 0, status_msg: raw.status_msg, videos };
    return { data, cached: raw.cached === true || raw.cached_at != null, credits_charged: raw.credits_charged };
}

module.exports = { normalize, validCursor };
