function validCursor(value) {
    return typeof value === 'string' && value.length <= 4096 && !!value.trim() && !/[\x00-\x1f\x7f]/.test(value);
}

function pagination(raw, target, rows) {
    if (!Array.isArray(rows) || raw.error || raw.success !== true ||
        (raw.status_code != null && raw.status_code !== 0) ||
        (raw.query != null && raw.query !== target.query) ||
        (raw.keyword != null && raw.keyword !== target.query)) throw Error('Invalid page');
    const flag = raw.has_more ?? raw.hasMore;
    if (flag !== undefined && ![0, 1, false, true, '0', '1'].includes(flag)) throw Error('Invalid pagination');
    if (flag === undefined && raw.cursor === undefined) throw Error('Missing pagination');
    const has_more = flag === undefined ? raw.cursor != null : flag === true || Number(flag) === 1;
    let cursor = null;
    if (has_more) {
        cursor = raw.cursor;
        if (!(validCursor(cursor) || (Number.isSafeInteger(cursor) && cursor >= 0)) ||
            String(cursor) === target.cursor) throw Error('Invalid cursor');
    }
    if (!rows.length && (has_more || raw.message || raw.total > 0)) throw Error('Unverified empty page');
    return { cursor, has_more };
}

module.exports = { validCursor, pagination };
