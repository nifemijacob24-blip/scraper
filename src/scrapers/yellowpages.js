const axios = require('axios');
const { Agent } = require('node:https');

const actorUrl = 'https://api.apify.com/v2/actors/dainty_screw~advanced-yellowpages-scraper/run-sync-get-dataset-items';
const httpsAgent = new Agent({ rejectUnauthorized: true, keepAlive: true, maxFreeSockets: 2 });

function searchUrl({ term, location, page }) {
    const url = new URL('https://www.yellowpages.com/search');
    url.searchParams.set('search_terms', term);
    url.searchParams.set('geo_location_terms', location);
    url.searchParams.set('page', String(page));
    return url.href;
}

async function fetchListings(target, key) {
    // The actor's input maxItems counts search pages, not dataset rows.
    const input = { site: 'us', startUrls: [{ url: searchUrl(target) }],
        maxItems: 1, proxyConfiguration: { useApifyProxy: false } };
    try {
        const { data } = await axios.post(actorUrl, input, {
            params: { timeout: 9, format: 'json' },
            headers: { Authorization: 'Bearer ' + key, Accept: 'application/json' },
            httpsAgent, proxy: false, maxRedirects: 0, maxContentLength: 4 * 1024 * 1024,
            signal: AbortSignal.timeout(9800)
        });
        return data;
    } catch (error) {
        // These statuses refer to the managed run, not a customer's search.
        const status = error.response?.status;
        if (status === 408 || error.response?.data?.error?.type === 'run-timeout-exceeded') {
            throw Object.assign(Error('Timeout'), { statusCode: 504 });
        }
        if ([400, 404, 422].includes(status)) throw Error('Search provider unavailable');
        throw error;
    }
}

function valid(ok) {
    if (!ok) throw Error('Invalid business listing');
}

function string(value) {
    if (value == null) return '';
    valid(typeof value === 'string');
    return value.trim();
}

function link(value, listing = false) {
    const input = string(value);
    if (!input) return null;
    const address = !listing && /^(?:[\w-]+\.)+[a-z]{2,}(?:[/?#]|$)/i.test(input) ? 'https://' + input : input;
    const url = new URL(address, listing && input.startsWith('/') ? 'https://www.yellowpages.com' : undefined);
    valid(['https:', 'http:'].includes(url.protocol) && !url.username && !url.password);
    if (listing) valid(/^(?:www\.)?(?:yellowpages|yp)\.com$/i.test(url.hostname) && !url.port);
    return url;
}

function business(item, target) {
    valid(item && !item.error && item.success !== false);
    if (item.page != null) valid(String(item.page) === String(target.page));
    if (item.sourceUrl) {
        const source = link(item.sourceUrl, true);
        if (source.pathname === '/search') {
            const params = source.searchParams;
            valid(params.get('search_terms') === target.term && params.get('geo_location_terms') === target.location &&
                (params.get('page') ?? '1') === String(target.page));
        }
    }
    const name = string(item.name), phone = string(item.phone), address = string(item.address);
    const website = link(item.website), listing = link(item.url, true);
    valid(name && (phone || address || website || listing));
    const rating = item.rating === '' ? null : item.rating ?? null;
    if (rating != null) {
        valid((typeof rating === 'number' && rating >= 0 && rating <= 5) ||
            (typeof rating === 'string' && /^(?:[0-4](?:\.\d+)?|5(?:\.0+)?|(?:one|two|three|four|five)(?: half)?)$/i.test(rating)));
    }
    const count = item.reviewCount ?? null;
    valid(count == null || ((typeof count === 'number' || typeof count === 'string') &&
        /^\d+$/.test(String(count)) && Number.isSafeInteger(Number(count))));
    valid(item.categories == null || Array.isArray(item.categories));
    return { name, phone, address, website: website?.href ?? null, yellowpages_url: listing?.href ?? '',
        rating_indicator: rating, review_count: count == null ? null : Number(count),
        rating, review_snippet: string(item.reviewSnippet), categories: (item.categories ?? []).map(string).filter(Boolean) };
}

function normalize(items, { term, location, page }) {
    // Bare empty datasets can also be produced by blocked or failed crawls.
    valid(Array.isArray(items) && items.length > 0);
    const query = { term, location, page };
    const seen = new Set(), businesses = [];
    for (const item of items) {
        const row = business(item, query);
        const identity = row.yellowpages_url ? new URL(row.yellowpages_url).pathname :
            JSON.stringify([row.name, row.address, row.phone, row.website]);
        if (seen.has(identity)) continue;
        seen.add(identity);
        businesses.push(row);
    }
    return { data: { query, total_results_on_page: businesses.length, businesses } };
}

module.exports = { searchUrl, fetchListings, normalize };
