const axios = require('axios');
const { agentFor } = require('../services/instagram-basic-profile');

function matches(value, target) {
    if (typeof value !== 'string' || !/^https?:\/\/(?:(?:www|m|web)\.)?facebook\.com\//i.test(value)) return false;
    const url = new URL(value);
    const expected = new URL(target.url);
    const path = u => u.pathname.replace(/\/$/, '').replace('/permalink/', '/posts/');
    return path(url) === path(expected) && [...expected.searchParams].every(([k, v]) => url.searchParams.get(k) === v);
}

function standard(node) {
    const content = node.comet_sections?.content?.story;
    const feedback = node.comet_sections?.feedback?.story?.story_ufi_container?.story?.feedback_context
        ?.feedback_target_with_context?.comet_ufi_summary_and_actions_renderer?.feedback;
    const actor = node.actors?.[0];
    const media = (content?.attachments || node.attachments)?.[0]?.styles?.attachment?.media;
    if (media?.__typename === 'Video') throw Error('Video details unavailable');
    return { post_id: node.post_id, url: node.permalink_url,
        creation_time: new Date(node.creation_time * 1000).toISOString(),
        description: content?.message?.text || content?.comet_sections?.message?.story?.message?.text,
        author: { ...actor, image: content?.actors?.[0]?.profile_picture?.uri },
        image_url: media?.photo_image?.uri || media?.image?.uri,
        like_count: feedback?.reaction_count?.count, share_count: feedback?.share_count?.count,
        comment_count: feedback?.comments_count_summary_renderer?.feedback?.comment_rendering_instance?.comments?.total_count,
        view_count: feedback?.video_view_count };
}

function reel(story, detail, target) {
    const context = story.short_form_video_context;
    const video = context.video;
    const links = context.playback_video?.videoDeliveryLegacyFields;
    const actor = context.video_owner;
    const feedback = detail?.fb_reel_react_button?.story?.feedback;
    const shares = detail?.feedback?.share_count_reduced;
    if (story.privacy_scope?.description === 'Private') throw Object.assign(Error('Unavailable'), { statusCode: 404 });
    if (story.privacy_scope?.description !== 'Public' || (!links?.browser_native_sd_url && !links?.browser_native_hd_url)) {
        throw Error('Missing public video');
    }
    if (!story.creation_time || !detail) throw Error('Incomplete reel');
    return { post_id: story.post_id, url: target.url, description: story.message?.text,
        creation_time: new Date(story.creation_time * 1000).toISOString(),
        author: { ...actor, image: actor?.displayPicture?.uri },
        like_count: feedback?.unified_reactors?.count ?? feedback?.likers?.count,
        comment_count: detail?.feedback?.total_comment_count,
        share_count: /^\d+$/.test(shares) ? Number(shares) : null,
        video: { id: video.id, sd_url: links.browser_native_sd_url, hd_url: links.browser_native_hd_url,
            thumbnail: video.first_frame_thumbnail,
            length_in_second: Number.isFinite(video.playable_duration_in_ms) ? video.playable_duration_in_ms / 1000 : null },
        music: context.track_title ? { track_title: context.track_title, id: context.soundtrack_info?.id } : null };
}

function parsePost(html, target) {
    const reelId = new URL(target.url).pathname.match(/^\/reel\/(\d+)$/)?.[1];
    const details = new Map();
    let story;
    // Only root results belong to this request. Suggested stories can contain unrelated post IDs.
    for (const match of html.matchAll(/<script\b[^>]*\btype="application\/json"[^>]*>([\s\S]*?)<\/script>/gi)) {
        if (!match[1].includes('post_id')) continue;
        let root;
        try { root = JSON.parse(match[1]); } catch { continue; }
        const stack = [root];
        while (stack.length) {
            const value = stack.pop();
            if (!value || typeof value !== 'object') continue;
            const data = value.__bbox?.result?.data;
            if (!data) {
                for (const child of Object.values(value)) if (child && typeof child === 'object') stack.push(child);
                continue;
            }
            if (reelId) {
                if (data.video?.id === reelId && data.video.creation_story?.short_form_video_context?.video?.id === reelId) {
                    story = data.video.creation_story;
                }
                if (data.post_id && data.feedback) details.set(data.post_id, data);
            } else {
                const node = data.node_v2 || data.node;
                if (matches(node?.permalink_url, target)) {
                    if (node.privacy_scope?.description === 'Private') throw Object.assign(Error('Unavailable'), { statusCode: 404 });
                    if (node.creation_time) return standard(node);
                }
            }
        }
    }
    if (story) return reel(story, details.get(story.post_id), target);
    throw Error('No matching public post');
}

async function readPost(target, proxy) {
    const { data, headers } = await axios.get(target.url, {
        httpsAgent: agentFor(proxy), proxy: false, maxRedirects: 0, responseType: 'text',
        maxContentLength: 6 * 1024 * 1024, signal: AbortSignal.timeout(9300),
        headers: { Accept: 'text/html', 'Accept-Language': 'en-US,en;q=0.9' }
    });
    if (!/^text\/html\b/i.test(headers['content-type'])) throw Error('Unexpected document');
    return parsePost(data, target);
}

function normalize(payload, target, direct = false) {
    const path = new URL(target.url).pathname;
    const postId = path.match(/\/(?:posts|permalink)\/(\d+)\/?$/)?.[1];
    const reelId = path.match(/^\/reel\/(\d+)$/)?.[1];
    if ((!direct && payload?.success !== true) || payload?.error ||
        typeof payload?.post_id !== 'string' || !/^[1-9]\d{0,19}$/.test(payload.post_id) ||
        (postId && payload.post_id !== postId) || (reelId && payload.video?.id !== reelId) ||
        (!matches(payload.url, target) && (payload.url != null || (!postId && !reelId))) ||
        typeof payload.creation_time !== 'string' || !Number.isFinite(Date.parse(payload.creation_time)) ||
        typeof payload.author?.name !== 'string' || !payload.author.name.trim() ||
        !(payload.description || payload.image_url || payload.video?.id) ||
        [payload.like_count, payload.comment_count, payload.share_count, payload.view_count]
            .some(n => n != null && (!Number.isSafeInteger(n) || n < 0))) throw Error('Incomplete post');
    const cached = !direct && (payload.cached === true || payload.cached_at != null);
    const data = {
        post_id: payload.post_id || null,
        url: payload.url || target.url,
        description: payload.description || "",
        creation_time: payload.creation_time || null,
        stats: {
            likes: payload.like_count ?? null,
            comments: payload.comment_count ?? null,
            shares: payload.share_count ?? null,
            views: payload.view_count ?? null
        },
        author: payload.author ? {
            id: payload.author.id || "",
            name: payload.author.name || "",
            url: payload.author.url || "",
            image: payload.author.image || null,
            is_verified: payload.author.is_verified ?? null
        } : null,
        media: {
            image_url: payload.image_url || null,
            video: payload.video ? {
                id: payload.video.id || "",
                sd_url: payload.video.sd_url || null,
                hd_url: payload.video.hd_url || null,
                thumbnail: payload.video.thumbnail || null,
                duration_sec: payload.video.length_in_second ?? null
            } : null
        },
        music: payload.music ? {
            id: payload.music.id || "",
            title: payload.music.track_title || ""
        } : null,
        cached,
        cached_at: cached ? payload.cached_at || null : null
    };
    return { data, cached, credits_charged: direct ? 1 : payload.credits_charged };
}

module.exports = { readPost, parsePost, normalize };
