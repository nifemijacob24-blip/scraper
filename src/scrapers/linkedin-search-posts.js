function normalize(raw, target) {
    if (raw?.success !== true || raw.error || !Array.isArray(raw.posts) ||
        (raw.query != null && raw.query !== target.query)) throw Error('Invalid search response');
    const cursor = raw.cursor ?? null;
    if (cursor != null && (!['number', 'string'].includes(typeof cursor) ||
        !/^(?:[1-9]|1[0-2])$/.test(String(cursor)) || Number(cursor) <= Number(target.cursor ?? 1))) {
        throw Error('Invalid pagination');
    }
    const has_more = cursor != null && Number(cursor) <= 11 && raw.has_more !== false;
    if (!raw.posts.length && (has_more || raw.message || raw.total > 0 || raw.query !== target.query)) {
        throw Error('Unverified empty results');
    }
    const seen = new Set();
    for (const post of raw.posts) {
        const page = new URL(post.url);
        if (!/^https:\/\/(?:[a-z]+\.)?linkedin\.com$/.test(page.origin) || page.username || page.password ||
            !/^\/(?:posts|feed\/update)\/[^/]+\/?$/.test(page.pathname) || seen.has(page.pathname) ||
            !(post.description || post.text || post.image || post.media || post.images?.length) ||
            (post.datePublished != null && !Number.isFinite(Date.parse(post.datePublished)))) {
            throw Error('Invalid post');
        }
        seen.add(page.pathname);
    }
    const posts = raw.posts.map(post => ({
        url: post.url || "",
        date_published: post.datePublished || null,
        text: post.description || post.text || "",
        media_url: post.image || post.media || null,
        images: Array.isArray(post.images) ? post.images : [],
        author: post.author ? {
            name: post.author.name || "",
            url: post.author.url || "",
            image: post.author.image || null,
            followers: post.author.followers ?? null
        } : null,
        stats: {
            likes: post.likeCount ?? null,
            comments: post.commentCount ?? null
        },
        sample_comments: Array.isArray(post.comments) ? post.comments.map(c => ({
            author: c.author || "",
            text: c.text || "",
            linkedin_url: c.linkedinUrl || ""
        })) : []
    }));
    return { data: { query: target.query, cursor, has_more, posts },
        cached: raw.cached === true || raw.cached_at != null, credits_charged: raw.credits_charged };
}

module.exports = { normalize };
