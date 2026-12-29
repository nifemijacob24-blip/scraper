const { createSearch } = require('./tiktok-search');
const { apiKey, keySetting, session, check } = require('./getanyapi');
const endpoint = '/v1/reddit/search';

function parameters({ query, filter, sort, timeframe, cursor, trim }) {
    return { query, filter, sort, timeframe, cursor, trim };
}

function createRedditSearch({ env = process.env, ...options } = {}) {
    const common = { endpoint, platform: 'Reddit', label: 'Reddit search', timeoutMs: 9800 };
    const legacy = createSearch({ ...common, parameters: t => {
        const { cursor, ...params } = parameters(t);
        return { ...params, after: cursor };
    }, normalize(raw, target) {
        check(raw?.success === true && !raw.error && Array.isArray(raw[target.filter]));
        return { data: { posts: raw.posts ?? [], comments: raw.comments ?? [], cursor: raw.after ?? null },
            cached: raw.cached, credits_charged: raw.credits_charged };
    } }, { ...options, env });
    const current = createSearch({ ...common, parameters, provider: 'GetAnyAPI', keySetting: keySetting(env),
        async request(target, key) {
            const { query, filter, sort, timeframe, cursor, trim } = target;
            const call = session(key);
            const d = filter === 'posts' ? await call.run('reddit.search', { query, sort, timeframe, cursor }) :
                await call.run('reddit.search_comments', { query, cursor });
            const rows = d[filter];
            check(Array.isArray(rows) && (rows.length || !d.nextCursor));
            const seen = new Set();
            const items = rows.map(r => {
                check(typeof r.id === 'string' && r.id && !seen.has(r.id) &&
                    typeof r.author === 'string' && Number.isFinite(r.createdUtc));
                seen.add(r.id);
                const common = { id: r.id, author: r.author, score: r.score, created_utc: r.createdUtc,
                    subreddit: r.subreddit, url: r.url };
                if (filter === 'comments') {
                    check(typeof r.body === 'string');
                    return { ...common, body: r.body, link_id: r.postId, link_title: r.postTitle, link_permalink: r.postUrl };
                }
                check(typeof r.title === 'string' && r.title.trim() && r.permalink);
                const post = { ...common, title: r.title, selftext: r.selftext, num_comments: r.numComments,
                    permalink: r.permalink, author_fullname: r.authorId, upvote_ratio: r.upvoteRatio };
                if (trim !== 'true') Object.assign(post, { over_18: r.nsfw, link_flair_text: r.flair, locked: r.isLocked,
                    archived: r.isArchived, media: r.media?.map(m => ({ type: m.type, url: m.url, videoUrl: m.videoUrl })) });
                return post;
            });
            return call.finish({ data: { cursor: d.nextCursor ?? null, posts: [], comments: [], [filter]: items } });
        }, normalize: result => result
    }, { ...options, env });
    return (t, ...args) => {
        const supported = t.filter === 'posts' || (t.timeframe === 'all' && t.sort === 'relevance');
        return (apiKey(env) && supported ? current : legacy)(t, ...args);
    };
}

module.exports = { endpoint, createRedditSearch };
