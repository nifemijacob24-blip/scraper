const axios = require('axios');
const { agentFor } = require('../services/instagram-basic-profile');
const { validCursor } = require('./facebook-group-posts');

function parseReels(html) {
    let collection;
    const fragments = new Map();
    function visit(value) {
        if (!value || typeof value !== 'object') return;
        if (value.aggregated_fb_shorts?.edges?.length) collection ??= value;
        if (Array.isArray(value.path) && value.path.includes('aggregated_fb_shorts') &&
            value.path.at(-1) === 'node' && value.data?.id) {
            const part = value.data;
            fragments.set(part.id, { ...fragments.get(part.id), ...part });
        }
        for (const child of Object.values(value)) visit(child);
    }
    for (const m of html.matchAll(/<script[^>]*type="application\/json"[^>]*>([\s\S]*?)<\/script>/g)) {
        let root;
        try { root = JSON.parse(m[1]); } catch { continue; }
        visit(root);
    }
    const feed = collection?.aggregated_fb_shorts;
    const page = feed?.page_info;
    if (typeof page?.has_next_page !== 'boolean') throw Error('Missing collection');
    const reels = feed.edges.map(edge => {
        const story = edge.profile_reel_node.node;
        const extra = fragments.get(story.id);
        const { video, playback_video, video_owner } = story.short_form_video_context;
        return {
            id: story.id, post_id: story.post_id, video_id: video.id,
            url: 'https://www.facebook.com/reel/' + video.id,
            creation_time: story.creation_time == null ? null : new Date(story.creation_time * 1000).toISOString(),
            description: story.message?.text ?? extra?.message?.text,
            feedback_id: story.feedback?.id ?? extra?.feedback?.id,
            play_time_in_ms: video.playable_duration_in_ms, thumbnail: video.first_frame_thumbnail,
            video_url: playback_video?.videoDeliveryLegacyFields?.browser_native_sd_url,
            author: video_owner && { ...video_owner, image: video_owner.profile_picture?.uri }
        };
    });
    return { reels, has_more: page.has_next_page, cursor: page.has_next_page ? page.end_cursor : null,
        next_page_id: page.has_next_page ? collection.id : null };
}

async function readReels({ url }, proxy) {
    const { data } = await axios.get(url + '/reels/', {
        httpsAgent: agentFor(proxy), proxy: false, signal: AbortSignal.timeout(9400),
        maxRedirects: 0, maxContentLength: 6 * 1024 * 1024,
        headers: { Accept: 'text/html', 'Accept-Language': 'en-US,en;q=0.9' }
    });
    return parseReels(data);
}

function normalize(raw, target, direct = false) {
    const cursor = raw?.cursor ?? null;
    const next_page_id = raw?.next_page_id ?? null;
    if (!Array.isArray(raw?.reels) || raw.success === false ||
        (!raw.reels.length && (direct || raw.success !== true || cursor)) ||
        (cursor !== null && (!validCursor(cursor) || !validCursor(next_page_id) || cursor === target.cursor)) ||
        (next_page_id !== null && !validCursor(next_page_id)) ||
        (raw.has_more != null && raw.has_more !== !!cursor)) throw Error('Invalid page');
    const seen = new Set();
    for (const reel of raw.reels) {
        const owner = reel.author;
        if (!validCursor(reel.id) || ![reel.post_id, reel.video_id].every(id => typeof id === 'string' && /^\d+$/.test(id)) ||
            seen.has(reel.video_id) || reel.url?.match(/^https:\/\/(?:www\.)?facebook\.com\/reel\/(\d+)\/?(?:\?.*)?$/)?.[1] !== reel.video_id ||
            (direct && (!owner?.id || !owner.name || !reel.creation_time)) ||
            ((direct || owner?.url) && owner?.url?.replace(/\/$/, '').toLowerCase() !== target.url.toLowerCase() &&
                owner?.id !== target.url.split('/').pop())) throw Error('Invalid reel');
        seen.add(reel.video_id);
    }
    const reels = raw.reels.map(reel => ({
        id: reel.id || "",
        post_id: reel.post_id || "",
        video_id: reel.video_id || "",
        url: reel.url || "",
        description: reel.description || "",
        creation_time: reel.creation_time || null,
        stats: {
            views: reel.view_count ?? null,
            duration_ms: reel.play_time_in_ms ?? null
        },
        media: {
            thumbnail: reel.thumbnail || null,
            video_url: reel.video_url || null
        },
        feedback_id: reel.feedback_id || null,
        music: reel.music ? {
            id: reel.music.id || "",
            track_title: reel.music.track_title || ""
        } : null,
        author: reel.author ? {
            id: reel.author.id || "",
            name: reel.author.name || "",
            url: reel.author.url || "",
            image: reel.author.image || null,
            is_verified: reel.author.is_verified ?? null
        } : null
    }));
    const data = { url: target.url, cursor, next_page_id, has_more: !!cursor, total_returned: reels.length, reels };
    return { data, cached: !direct && (raw.cached === true || raw.cached_at != null),
        credits_charged: direct ? 1 : raw.credits_charged };
}

module.exports = { parseReels, readReels, normalize };
