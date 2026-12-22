const origin = 'https://www.google.com';

function resultUrl(href) {
    if (typeof href !== 'string' || !href) return;
    try {
        let url = new URL(href);
        if (url.origin === origin && url.pathname === '/url') {
            url = new URL(url.searchParams.get('q') || url.searchParams.get('url'));
        }
        if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password ||
            ['consent.google.com', 'accounts.google.com', 'www.googleadservices.com'].includes(url.hostname) ||
            (url.origin === origin && /^\/(?:search|sorry|aclk|url|preferences|setprefs|webhp|imgres)(?:\/|$)/.test(url.pathname))) return;
        return url.href;
    } catch { return; }
}

function normalizeResults(rows) {
    if (!Array.isArray(rows)) throw Error('Missing search results');
    const seen = new Set();
    const results = [];
    for (const row of rows) {
        const url = resultUrl(row?.url);
        if (!url || !/^https?:\/\//i.test(row.url) || typeof row.title !== 'string' || !row.title.trim() ||
            (row.description != null && typeof row.description !== 'string')) throw Error('Incomplete search result');
        if (seen.has(url)) continue;
        seen.add(url);
        results.push({ url: row.url, title: row.title.trim(), description: row.description ?? '' });
    }
    return results;
}

function normalizeSearch(raw, target) {
    if (raw?.success !== true || raw.error || (raw.results?.length === 0 && (raw.message || raw.total > 0)) ||
        (raw.query != null && raw.query !== target.query) ||
        (raw.page != null && Number(raw.page) !== target.page)) throw Error('Incomplete search');
    return { data: { results: normalizeResults(raw.results) }, credits_charged: raw.credits_charged,
        cached: raw.cached === true || raw.cached_at != null };
}

module.exports = { normalizeSearch };
