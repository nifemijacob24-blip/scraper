const text = v => typeof v === 'string' && !!v.trim();
const count = v => Number.isSafeInteger(v) && v >= 0;
const rating = v => Number.isFinite(v) && v >= 1 && v <= 5;

function valid(condition) {
    if (!condition) throw Error('Incomplete Maps response');
}

function optional(value) {
    if (value == null || value === '') return null;
    valid(text(value));
    return value.trim();
}

function link(value) {
    if (!optional(value)) return null;
    const url = new URL(value);
    valid(['https:', 'http:'].includes(url.protocol) && !url.username && !url.password);
    return url.href;
}

function placeUrl(value) {
    if (!text(value) || value.length > 8192 || /[\\\x00-\x1f\x7f]/.test(value)) return;
    let url;
    try { url = new URL(value.trim()); } catch { return; }
    if (!/^https?:$/.test(url.protocol) || !/^(?:www\.|maps\.)?google\.com$/i.test(url.hostname) ||
        url.username || url.password || url.port) return;
    const params = url.searchParams;
    const root = /^\/maps\/?$/.test(url.pathname);
    const named = /^\/maps\/place\/[^/]+/.test(url.pathname);
    const cid = params.get('cid'), place = params.get('query_place_id');
    if (!named && !(root && cid) && !((root || /^\/maps\/search\/?$/.test(url.pathname)) && place)) return;
    if (cid != null && (!/^[1-9]\d{0,19}$/.test(cid) || params.getAll('cid').length !== 1)) return;
    if (place != null && (!/^[\w-]{8,255}$/.test(place) || params.getAll('query_place_id').length !== 1)) return;
    if (['url','continue','redirect','next'].some(key => params.has(key))) return;
    url.protocol = 'https:';
    url.hash = '';
    return url.href;
}

function listing(item) {
    const coords = item?.location;
    valid(text(item?.title) && (text(item.address) || coords));
    if (coords != null) valid(Number.isFinite(coords.lat) && Math.abs(coords.lat) <= 90 &&
        Number.isFinite(coords.lng) && Math.abs(coords.lng) <= 180);
    valid(item.totalScore == null || rating(item.totalScore));
    valid(item.reviewsCount == null || count(item.reviewsCount));
    return {
        title: item.title.trim(), category: optional(item.categoryName), address: optional(item.address),
        phone: optional(item.phoneUnformatted || item.phone), website: link(item.website),
        rating: item.totalScore ?? null, reviews_count: item.reviewsCount ?? null,
        location: coords ? { lat: coords.lat, lng: coords.lng } : null
    };
}

function review(item) {
    const stars = item?.stars ?? item?.rating;
    valid(text(item?.reviewId) && rating(stars));
    valid(item.likesCount == null || count(item.likesCount));
    const photos = item.reviewImageUrls ?? item.images ?? [];
    valid(Array.isArray(photos));
    const date = optional(item.publishedAtDate || item.publishedAt || item.date);
    valid(date);
    return {
        review_id: item.reviewId, author_name: optional(item.name || item.reviewerName), rating: stars,
        text: optional(item.text || item.reviewText) ?? '', date_text: date,
        likes: item.likesCount ?? null, owner_response: optional(item.responseFromOwnerText),
        photos: photos.map(link).filter(Boolean)
    };
}

function normalize(rows, target, byPlaceId = false) {
    valid(Array.isArray(rows) && rows.length > 0 && rows.length <= target.limit &&
        rows.every(row => row && !row.error && row.success !== false));
    if (!target.url) {
        const listings = rows.map(listing);
        const keys = listings.map(row => JSON.stringify([row.title, row.address, row.location]));
        valid(new Set(keys).size === listings.length);
        return { data: { query: target.query, location: target.location || null, total_results: listings.length, listings } };
    }
    const place = new URL(target.url);
    const expected = place.searchParams.get('query_place_id');
    const hex = place.pathname.match(/!1s0x[\da-f]+:(0x[\da-f]{1,16})\b/i)?.[1];
    const cid = place.searchParams.get('cid') || (hex && BigInt(hex).toString());
    for (const [field, requested] of [['placeId', expected], ['cid', cid]]) {
        const ids = rows.map(row => row[field]).filter(id => id != null);
        valid(ids.every(text) && new Set(ids).size <= 1);
        // The place-ID adapter sends the CID as the lookup key but receives only place IDs.
        if (requested && !(byPlaceId && field === 'cid' && !ids.length)) {
            valid(ids.length === rows.length && ids[0] === requested);
        }
    }
    const reviews = rows.map(review);
    valid(new Set(reviews.map(row => row.review_id)).size === reviews.length);
    for (let i = 1; i < reviews.length; i++) {
        const previous = reviews[i - 1], current = reviews[i];
        if (target.sort === 'highest') valid(previous.rating >= current.rating);
        if (target.sort === 'lowest') valid(previous.rating <= current.rating);
        if (target.sort === 'newest' && rows[i - 1].publishedAtDate && rows[i].publishedAtDate) {
            valid(Date.parse(previous.date_text) >= Date.parse(current.date_text));
        }
    }
    return { data: { place_url: target.url, sort: target.sort, total_reviews_extracted: reviews.length, reviews } };
}

module.exports = { normalize, placeUrl };
