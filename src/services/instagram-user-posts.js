const { queues, backupSettings, getBasicProfile } = require('./instagram-basic-profile');
const { createTimelineReader } = require('./instagram-full-profile');
const { createPostsParser, parseContinuation } = require('../scrapers/instagram-user-posts');
const { notifyProfileFailure } = require('../utils/notifier');
const { resultCost } = require('./instagram-profile-credits');

function failure(statusCode, message) {
    return Object.assign(new Error(message), { statusCode });
}

async function providerPage(handle, trim, cursor) {
    const key = process.env.SCRAPE_CREATORS_API_KEY;
    if (!key) throw failure(502, 'Posts fallback unavailable.');
    const url = new URL('https://api.scrapecreators.com/v2/instagram/user/posts');
    url.searchParams.set('handle', handle);
    if (cursor) url.searchParams.set('next_max_id', cursor);
    if (trim) url.searchParams.set('trim', 'true');
    const response = await fetch(url, {
        headers: { 'x-api-key': key, Accept: 'application/json' },
        signal: AbortSignal.timeout(15000)
    });
    if (response.status === 400 && cursor) throw failure(400, 'Invalid or expired cursor. Restart pagination.');
    if (response.status === 404) throw failure(404, 'Instagram account not found.');
    if (!response.ok) throw failure(502, 'Posts provider unavailable.');
    const payload = await response.json();
    if (payload.success !== true || payload.error || !Array.isArray(payload.items) ||
        payload.user?.username?.toLowerCase() !== handle ||
        !payload.items.every(post => post && (post.code || post.pk || post.id)) ||
        (!payload.items.length && (payload.message || payload.more_available || payload.num_results > 0))) {
        throw failure(502, 'Incomplete posts response.');
    }
    const next = payload.more_available ? payload.next_max_id : null;
    if (payload.more_available && (!next || typeof next !== 'string' || next === cursor)) {
        throw failure(502, 'Invalid posts continuation.');
    }
    const charge = resultCost(payload);
    return { user: payload.user, posts: payload.items, post_count: payload.items.length,
        has_more: !!next, next_cursor: next, credits_charged: charge };
}

// Start a provider timeline lazily. Never pass the web cursor to the v2 API.
async function resumePage(handle, trim, continuation, fallback) {
    const { id, codes } = continuation;
    const first = await fallback(handle, trim, null);
    const boundary = first.posts.findIndex(post => post.code === codes.at(-1));
    if (String(first.user.pk ?? first.user.id) !== id || boundary < 0) {
        throw failure(409, 'Timeline changed. Restart pagination.');
    }
    const unseen = posts => posts.filter(post => !codes.includes(post.code));
    let posts = unseen(first.posts.slice(boundary + 1));
    let page = first;
    if (!posts.length && first.next_cursor) {
        page = await fallback(handle, trim, first.next_cursor);
        if (String(page.user.pk ?? page.user.id) !== id) throw failure(502, 'Mismatched timeline.');
        posts = unseen(page.posts);
    }
    if (!posts.length && page.has_more) throw failure(409, 'Timeline changed. Restart pagination.');
    return { ...page, posts, post_count: posts.length,
        credits_charged: resultCost(page) };
}

function createPostsLookup({ fallback = providerPage, remember = getBasicProfile.rememberProfile,
    notify = notifyProfileFailure, ...options } = {}) {
    const cache = new Map();
    const pending = new Map();
    const readTimeline = createTimelineReader({ ...options, parserFactory: createPostsParser,
        notify: event => notify({ ...event, posts: true }) });

    function invalidate(handle, staleCursor) {
        for (const [key, entry] of cache) {
            if (JSON.parse(key)[0] === handle && (!staleCursor || entry.data.next_cursor === staleCursor)) {
                cache.delete(key);
            }
        }
    }

    async function load(handle, trim, cursor, continuation, key, onCharge) {
        let page;
        if (continuation) {
            try {
                page = await resumePage(handle, trim, continuation, fallback);
            } catch (error) {
                if (error.statusCode === 409) invalidate(handle, cursor);
                throw error;
            }
        } else if (cursor) {
            try {
                page = await fallback(handle, trim, cursor);
            } catch (error) {
                if (error.statusCode === 400) invalidate(handle, cursor);
                throw error;
            }
        } else page = await readTimeline(handle, trim) || await fallback(handle, trim, null);
        if (page.user.is_private) {
            invalidate(handle);
            throw failure(403, 'The account is private.');
        }
        const { credits_charged: ignored, ...data } = page;
        const credits_charged = resultCost(page);
        if (credits_charged) await onCharge?.(credits_charged);
        remember(page.user);
        if (key && credits_charged && Buffer.byteLength(JSON.stringify(data)) <= 1024 * 1024) {
            cache.delete(key);
            if (cache.size >= 64) cache.delete(cache.keys().next().value);
            cache.set(key, { time: Date.now(), data });
        }
        return { ...data, credits_charged };
    }

    return async function lookup(handle, trim, cursor = null, maxAgeMs, onCharge) {
        const continuation = parseContinuation(cursor, handle);
        const key = JSON.stringify([handle, trim, cursor]);
        // Only the first page can be cached. Continuations always use the provider.
        const cacheEnabled = !cursor && Number.isFinite(maxAgeMs) && maxAgeMs > 0;
        const hit = cacheEnabled && cache.get(key);
        if (hit && Date.now() - hit.time <= maxAgeMs) return { ...hit.data, credits_charged: 0 };
        const requestKey = key + '/' + (cacheEnabled ? maxAgeMs : 'fresh');
        if (pending.has(requestKey)) return { ...await pending.get(requestKey), credits_charged: 0 };
        const request = queues.runLookup(() =>
            load(handle, trim, cursor, continuation, cacheEnabled ? key : null, onCharge));
        pending.set(requestKey, request);
        try { return await request; }
        finally { pending.delete(requestKey); }
    };
}

const getUserPosts = createPostsLookup(backupSettings(process.env));
module.exports = { createPostsLookup, getUserPosts };
