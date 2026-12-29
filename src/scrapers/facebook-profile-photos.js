const axios = require('axios');
const { agentFor } = require('../services/instagram-basic-profile');
const { validCursor } = require('./facebook-group-posts');

function facebookLink(value) {
    if (typeof value !== 'string') throw Error('Missing Facebook link');
    const link = new URL(value);
    if (!['https://www.facebook.com', 'https://web.facebook.com', 'https://facebook.com'].includes(link.origin) ||
        link.username || link.password) throw Error('Unexpected Facebook link');
    link.hostname = 'www.facebook.com';
    return link;
}

function parsePhotos(html, target) {
    if (/<title[^>]*>[^<]*(?:checkpoint|security check|log into facebook)/i.test(html)) throw Error('Unavailable page');
    const expected = target.url.toLowerCase() + '/photos';
    for (const match of html.matchAll(/<script[^>]*type="application\/json"[^>]*>([\s\S]*?)<\/script>/g)) {
        if (!match[1].includes('pageItems')) continue;
        let root;
        try { root = JSON.parse(match[1]); } catch { continue; }
        const stack = [root];
        while (stack.length) {
            const section = stack.pop();
            if (!section || typeof section !== 'object') continue;
            if (section.section_type === 'PHOTOS' && section.all_collections?.nodes) {
                for (const node of section.all_collections.nodes) {
                    const collection = node.style_renderer?.collection;
                    const feed = collection?.pageItems;
                    if (!feed) continue;
                    const link = facebookLink(section.url);
                    const page = feed.page_info;
                    if ((link.origin + link.pathname).toLowerCase().replace(/\/$/, '') !== expected ||
                        !validCursor(collection.id) || collection.id !== node.id ||
                        typeof page?.has_next_page !== 'boolean' || !Array.isArray(feed.edges) || !feed.edges.length) {
                        throw Error('Invalid photo collection');
                    }
                    const photos = feed.edges.map(edge => {
                        const item = edge.node;
                        const photo = item?.node;
                        if (photo?.__typename !== 'Photo') throw Error('Invalid photo');
                        return { photo_id: photo.id, url: item.url, thumbnail: item.image?.uri,
                            accessibility_caption: photo.accessibility_caption, viewer_image: photo.viewer_image };
                    });
                    return { photos, has_more: page.has_next_page, cursor: page.has_next_page ? page.end_cursor : null,
                        next_page_id: page.has_next_page ? collection.id : null };
                }
            }
            for (const child of Object.values(section)) if (child && typeof child === 'object') stack.push(child);
        }
    }
    throw Error('Missing photo collection');
}

async function readPhotos(target, proxy) {
    const url = target.url + '/photos/';
    const { data } = await axios.get(url, {
        httpsAgent: agentFor(proxy), proxy: false, signal: AbortSignal.timeout(9400),
        maxContentLength: 6 * 1024 * 1024, maxRedirects: 1,
        beforeRedirect(options) {
            // Facebook sometimes routes the same public tab to its web subdomain.
            if (options.href?.split('?')[0] !== url.replace('www.facebook.com', 'web.facebook.com')) {
                throw Error('Unexpected redirect');
            }
        },
        headers: { Accept: 'text/html', 'Accept-Language': 'en-US,en;q=0.9' }
    });
    return parsePhotos(data, target);
}

function imageLink(value) {
    if (value == null) return null;
    if (typeof value !== 'string' || !/^https:\/\/(?:[a-z0-9-]+\.)+(?:fbcdn\.net|facebook\.com|fbsbx\.com)\//i.test(value)) {
        throw Error('Invalid photo image');
    }
    return value;
}

function normalize(raw, target, direct = false) {
    const cursor = raw?.cursor ?? null;
    const next_page_id = raw?.next_page_id ?? null;
    if (!Array.isArray(raw?.photos) || (!direct && raw.success !== true) || raw.success === false ||
        (!raw.photos.length && (direct || cursor || raw.has_more === true)) ||
        (cursor !== null && (!validCursor(cursor) || !validCursor(next_page_id) || cursor === target.cursor)) ||
        (next_page_id !== null && !validCursor(next_page_id)) ||
        (raw.has_more != null && raw.has_more !== !!cursor)) throw Error('Invalid photo page');

    const seen = new Set();
    const photos = raw.photos.map(photo => {
        const id = photo.photo_id ?? photo.id;
        const link = facebookLink(photo.url);
        const image = photo.viewer_image;
        const thumbnail = imageLink(photo.thumbnail);
        const high_res_image = imageLink(image?.uri);
        const caption = photo.accessibility_caption ?? null;
        if (typeof id !== 'string' || !/^[1-9]\d{0,19}$/.test(id) || seen.has(id) ||
            !/^\/photo(?:\.php|\/)?$/.test(link.pathname) || link.searchParams.get('fbid') !== id ||
            (!thumbnail && !high_res_image) || (caption !== null && typeof caption !== 'string') ||
            [image?.width, image?.height].some(n => n != null && (!Number.isSafeInteger(n) || n <= 0))) {
            throw Error('Invalid photo details');
        }
        seen.add(id);
        return { id, url: link.href, caption, thumbnail, high_res_image,
            dimensions: image ? { width: image.width ?? null, height: image.height ?? null } : null };
    });
    const data = { url: target.url, cursor, next_page_id, has_more: !!cursor, total_returned: photos.length, photos };
    return { data, cached: !direct && (raw.cached === true || raw.cached_at != null),
        credits_charged: direct ? 1 : raw.credits_charged };
}

module.exports = { parsePhotos, readPhotos, normalize };
