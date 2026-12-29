const { readCompany } = require('./linkedin-company');

function normalize(raw, target, direct = false) {
    if ((!direct && raw?.success !== true) || raw?.error || !Array.isArray(raw?.posts) ||
        (raw.page != null && String(raw.page) !== target.page) ||
        (!raw.posts.length && (direct || raw.message || raw.total > 0))) throw Error('Incomplete posts page');
    const seen = new Set();
    const posts = raw.posts.map(post => {
        const link = new URL(post.url);
        const match = /^\/posts\/[^/]+-activity-([1-9]\d{0,19})(?:-[^/]+)?\/?$/.exec(link.pathname);
        if (!/^https:\/\/(?:[a-z]{2}|www)\.linkedin\.com$/.test(link.origin) || link.username || link.password ||
            !match || (!direct && post.id !== match[1]) || seen.has(match[1]) ||
            typeof post.datePublished !== 'string' || !Number.isFinite(Date.parse(post.datePublished)) ||
            (post.text != null && typeof post.text !== 'string')) throw Error('Invalid post');
        seen.add(match[1]);
        return { id: match[1], url: post.url, date_published: post.datePublished, text: post.text ?? '' };
    });
    return { data: { page: Number(target.page), total_posts_returned: posts.length, posts },
        cached: !direct && (raw.cached === true || raw.cached_at != null),
        credits_charged: direct ? 1 : raw.credits_charged };
}

module.exports = { readCompany, normalize };
