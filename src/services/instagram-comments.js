const { createPostReader, createResultLookup } = require('./instagram-media');
const { backupSettings } = require('./instagram-basic-profile');
const { parsePublicComments, parseManagedComments, publicBoundary } = require('../scrapers/instagram-comments');
const { COMMENTS_WITH_REPLIES_COST, resultCost } = require('./instagram-profile-credits');
const { ProfileBusyError } = require('./instagram-capacity');
const { notifyProfileFailure } = require('../utils/notifier');

function failure(statusCode) {
    return Object.assign(Error('Comments unavailable.'), { statusCode });
}

async function fetchComments({ shortcode, cursor, includeReplies }) {
    const key = process.env.SCRAPE_CREATORS_API_KEY;
    if (!key) throw failure(502);
    const url = new URL('https://api.scrapecreators.com/v2/instagram/post/comments');
    url.searchParams.set('url', 'https://www.instagram.com/p/' + shortcode + '/');
    if (cursor) url.searchParams.set('cursor', cursor);
    if (includeReplies) url.searchParams.set('include_replies', 'true');
    const response = await fetch(url, {
        headers: { 'x-api-key': key, Accept: 'application/json' },
        redirect: 'error', signal: AbortSignal.timeout(35000)
    });
    if (!response.ok) throw failure([400, 404, 422, 429, 504].includes(response.status) ? response.status : 502);
    return response.json();
}

function createCommentsLookup({ fetchPage = fetchComments, notify = notifyProfileFailure, runLookup, ...options } = {}) {
    const read = createPostReader({
        ...options, path: code => 'p/' + code + '/', parse: parsePublicComments,
        notify: event => notify({ ...event, comments: true, errorMsg: 'Public comments unavailable. Trying fallback.' })
    });
    const cache = new Map();
    const cacheKey = ({ shortcode, includeReplies, cursor }) => JSON.stringify([shortcode, includeReplies, cursor]);
    const modes = new Map();

    async function managed({ shortcode, includeReplies }, cursor) {
        const mode = includeReplies + '/' + !!cursor;
        const health = modes.get(mode) ?? { failures: 0, resumeAt: 0 };
        if (Date.now() < health.resumeAt) throw failure(503);
        try {
            const payload = await fetchPage({ shortcode, cursor, includeReplies });
            const data = parseManagedComments(payload, cursor, includeReplies);
            modes.delete(mode);
            return { data, credits_charged: data.comments.length ? resultCost(payload) : 0 };
        } catch (error) {
            if (error instanceof ProfileBusyError) throw error;
            if (cursor && [400, 422].includes(error.statusCode)) throw failure(400);
            if (![400, 404, 422].includes(error.statusCode)) {
                if (++health.failures >= 3) {
                    health.resumeAt = Date.now() + 300000;
                    health.failures = 0;
                }
                modes.set(mode, health);
            }
            throw error;
        }
    }

    async function resume(params, ids) {
        // Sending the web cursor directly can silently replay the first comments.
        let page = await managed(params, null);
        const boundary = page.data.comments.findIndex(row => row.id === ids.at(-1));
        if (boundary < 0) throw failure(409);
        const unseen = rows => rows.filter(row => !ids.includes(row.id));
        let comments = unseen(page.data.comments.slice(boundary + 1));
        if (!comments.length && page.data.cursor) {
            page = await managed(params, page.data.cursor);
            comments = unseen(page.data.comments);
        }
        if (!comments.length && page.data.cursor) throw failure(409);
        return { data: { comments, cursor: page.data.cursor }, credits_charged: comments.length ? page.credits_charged : 0 };
    }

    const lookup = createResultLookup(async params => {
        const { cursor, includeReplies, boundary } = params;
        if (!cursor && !includeReplies) {
            const data = await read(params);
            if (data) return { data, credits_charged: data.comments.length ? 1 : 0 };
        }
        try {
            return boundary ? await resume(params, boundary) : await managed(params, cursor);
        } catch (error) {
            if (cursor && [400, 409].includes(error.statusCode)) {
                const key = cacheKey({ ...params, cursor: null });
                if (cache.get(key)?.data.cursor === cursor) cache.delete(key);
            }
            throw error;
        }
    }, { cache, cacheKey, runLookup, freshCost: p => p.includeReplies ? COMMENTS_WITH_REPLIES_COST : 1 });

    return async ({ shortcode, cursor = null, includeReplies = false, cache_max_age }, onCharge, balance) => {
        const boundary = publicBoundary(cursor, shortcode, includeReplies);
        const result = await lookup({ shortcode, cursor, boundary, includeReplies,
            cache_max_age: cursor ? undefined : cache_max_age }, onCharge, balance);
        return { ...result.data, credits_charged: result.credits_charged };
    };
}

module.exports = { createCommentsLookup, getPostComments: createCommentsLookup(backupSettings(process.env)) };
