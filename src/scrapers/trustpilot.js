const { domainToASCII } = require('node:url');

function domainName(value) {
    if (typeof value !== 'string' || !value.trim() || /[^\p{L}\p{N}\p{M}.-]/u.test(value.trim())) return;
    const domain = domainToASCII(value.trim().toLowerCase());
    if (domain.length > 253 || !/\.[a-z][a-z0-9-]+$/.test(domain)) return;
    if (domain.split('.').every(label => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label))) return domain;
}

function requireValid(condition) {
    if (!condition) throw Error('Invalid Trustpilot response');
}

const text = value => typeof value === 'string' && !!value.trim();
const count = value => Number.isSafeInteger(value) && value >= 0;

function fields(row, strings, counts, flags) {
    const result = {};
    for (const [keys, type] of [[strings, v => typeof v === 'string'], [counts, count], [flags, v => typeof v === 'boolean']]) {
        for (const key of keys) {
            if (!Object.hasOwn(row, key)) continue;
            requireValid(row[key] == null || type(row[key]));
            result[key] = row[key];
        }
    }
    return result;
}

function trustpilotPath(value, type) {
    requireValid(text(value));
    const url = new URL(value);
    requireValid(url.protocol === 'https:' && !url.username && !url.password && !url.port &&
        /^(?:[a-z0-9-]+\.)?trustpilot\.com$/.test(url.hostname));
    const [, prefix, id, ...rest] = url.pathname.split('/');
    requireValid(prefix === type && !!id && !rest.some(Boolean));
    return id;
}

function reviews(raw, target) {
    const output = raw.output;
    requireValid(output && !output.error);
    if (output.found === false && (!output.reason || output.reason === 'not_found')) {
        throw Object.assign(Error('No reviews found'), { statusCode: 404 });
    }
    const page = output.data;
    requireValid(output.found === true && Array.isArray(page?.items) && page.items.length > 0 &&
        page.items.length <= target.limit);
    if (page.domain != null) requireValid(domainName(page.domain) === target.domain);
    const seen = new Set();
    const items = page.items.map(row => {
        requireValid(Number.isInteger(row?.rating) && row.rating >= 1 && row.rating <= 5 &&
            (!target.stars || String(row.rating) === target.stars) && (text(row.text) || text(row.title)));
        const id = trustpilotPath(row.url, 'reviews');
        requireValid(/^[a-z0-9_-]+$/i.test(id) && !seen.has(id));
        seen.add(id);
        return fields(row, ['title', 'text', 'url', 'author', 'authorCountry', 'language', 'avatarUrl', 'ownerResponseText'],
            ['createdUtc', 'rating', 'reviewerReviewsCount', 'ownerResponseUtc'], ['verified']);
    });
    return { query: { domain: target.domain, limit: target.limit, sort: target.sort, stars: target.stars }, data: { items } };
}

function search(raw, target) {
    requireValid(raw.success === true);
    const page = raw.data;
    const rows = page?.items ?? page?.businesses ?? page?.results ?? page?.data ?? page;
    requireValid(Array.isArray(rows) && !page.error && page.success !== false);
    requireValid(rows.length || !(page.total > 0 || page.has_more || page.cursor));
    const seen = new Set();
    const businesses = rows.map(row => {
        const author = row?.author ?? row;
        const domain = domainName(author?.username ?? author?.domain ?? author?.id);
        requireValid(domain && !seen.has(domain) && text(author.display_name ?? author.name));
        if (author.url != null) requireValid(domainName(trustpilotPath(author.url, 'review')) === domain);
        seen.add(domain);
        const safe = fields(author, ['id', 'username', 'display_name', 'name', 'domain', 'avatar_url', 'bio', 'url',
            'location', 'external_url'], ['posts_count', 'followers', 'following', 'likes_count'], ['verified']);
        return row.author ? { author: safe } : safe;
    });
    return { query: target.query, total_results: businesses.length, businesses };
}

function normalize(kind, raw, target) {
    requireValid(raw && raw.success !== false && !raw.error);
    return { data: kind === 'reviews' ? reviews(raw, target) : search(raw, target),
        cached: raw.cached === true || raw.replayed === true || raw.credits_charged === 0 };
}

module.exports = { domainName, normalize };
