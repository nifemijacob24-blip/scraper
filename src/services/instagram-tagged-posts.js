const { createResultCache } = require('./result-cache');
const { parseTaggedPage } = require('../scrapers/instagram-tagged-posts');
const { createResultLookup } = require('./instagram-media');
const { ProfileBusyError } = require('./instagram-capacity');

async function fetchTaggedPage(userId, cursor) {
    const any = require('./getanyapi-instagram');
    if (any.apiKey()) return any.tagged(userId, cursor, any.apiKey());
    const key = process.env.SCRAPE_CREATORS_API_KEY;
    if (!key) throw Error('Tagged posts unavailable.');
    const url = new URL('https://api.scrapecreators.com/v1/instagram/user/tagged-posts');
    url.searchParams.set('user_id', userId);
    if (cursor) url.searchParams.set('cursor', cursor);
    const response = await fetch(url, {
        headers: { 'x-api-key': key, Accept: 'application/json' },
        redirect: 'error', signal: AbortSignal.timeout(9800)
    });
    if (!response.ok) {
        const statusCode = [400, 404, 422, 429, 504].includes(response.status) ? response.status : 502;
        throw Object.assign(Error('Tagged posts unavailable.'), { statusCode });
    }
    return response.json();
}

function createTaggedPostsLookup({ fetchPage = fetchTaggedPage, runLookup } = {}) {
    // The public profile timeline contains published posts, not tagged posts.
    // Only the managed tagged feed currently supplies the requested collection.
    const cache = createResultCache(64, 512 * 1024);
    const cacheKey = ({ userId, cursor }) => JSON.stringify([userId, cursor]);
    const firstPage = { failures: 0, resumeAt: 0 };
    const continuation = { failures: 0, resumeAt: 0 };
    const lookup = createResultLookup(async ({ userId, cursor }) => {
        const health = cursor ? continuation : firstPage;
        if (Date.now() < health.resumeAt) {
            throw Object.assign(Error('Tagged posts temporarily unavailable.'), { statusCode: 503 });
        }
        try {
            const payload = await fetchPage(userId, cursor);
            const data = parseTaggedPage(payload, userId, cursor);
            health.failures = 0;
            health.resumeAt = 0;
            return { data, cached: payload.cached, credits_charged: payload.credits_charged };
        } catch (error) {
            if (error instanceof ProfileBusyError) throw error;
            if (cursor && [400, 422].includes(error.statusCode)) {
                // A restart must not serve the same expired cursor from page one.
                const firstKey = cacheKey({ userId, cursor: null });
                if (cache.get(firstKey)?.data.cursor === cursor) cache.delete(firstKey);
                throw Object.assign(Error('Invalid or expired cursor. Restart pagination.'), { statusCode: 400 });
            }
            if (![400, 404, 422].includes(error.statusCode) && ++health.failures >= 3) {
                health.resumeAt = Date.now() + 300000;
                health.failures = 0;
            }
            throw error;
        }
    }, { cache, cacheKey, runLookup });

    return async ({ userId, cursor = null, cache_max_age }, onCharge, balance) => {
        const result = await lookup({ userId, cursor, cache_max_age: cursor ? undefined : cache_max_age },
            onCharge, balance);
        return { ...result.data, credits_charged: result.credits_charged };
    };
}

module.exports = { createTaggedPostsLookup, getTaggedPosts: createTaggedPostsLookup() };
