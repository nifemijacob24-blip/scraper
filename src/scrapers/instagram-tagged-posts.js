const { validCursor: validTaggedCursor } = require('./instagram-pagination');

function invalidPage() {
    return Object.assign(Error('Incomplete tagged posts page.'), { statusCode: 502 });
}

function parseTaggedPage(payload, userId, cursor) {
    if (payload?.success !== true || payload.error || payload.data?.success === false ||
        payload.data?.error) throw invalidPage();
    const page = payload.posts !== undefined ? payload : payload.data;
    if (!page || [payload.user_id, page.user_id].some(id => id != null && String(id) !== userId)) {
        throw invalidPage();
    }

    const posts = page.posts;
    const more = payload.has_more ?? payload.data?.has_more;
    const next = payload.cursor ?? payload.data?.cursor ?? null;
    if (!Array.isArray(posts) || typeof more !== 'boolean' ||
        (more && (!posts.length || !validTaggedCursor(next) || next === cursor)) ||
        (!posts.length && (next || page.message || payload.message || page.num_results > 0))) throw invalidPage();

    // Authors are the people who tagged the account. They can differ from user_id.
    const codes = new Set();
    const ids = new Set();
    for (const post of posts) {
        const pk = post?.pk ?? post?.id;
        if (typeof post?.code !== 'string' || !/^[A-Za-z0-9_-]{1,32}$/.test(post.code) ||
            codes.has(post.code) || (pk != null && (
                (typeof pk !== 'string' && !Number.isSafeInteger(pk)) ||
                !/^\d+(?:_\d+)?$/.test(pk) || ids.has(String(pk))))) throw invalidPage();
        codes.add(post.code);
        if (pk != null) ids.add(String(pk));
    }
    return { posts, cursor: more ? next : null, has_more: more };
}

module.exports = { parseTaggedPage, validTaggedCursor };
