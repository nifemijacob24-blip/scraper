const axios = require('axios');
const { agentFor } = require('../services/instagram-basic-profile');
const { validCursor } = require('./facebook-group-posts');

const reactionNames = {
    '1635855486666999': 'like', '1678524932434102': 'love', '115940658764963': 'haha',
    '478547315650144': 'wow', '908563459236466': 'sad', '444813342392137': 'anger',
    '613557422527858': 'care'
};
const count = n => Number.isSafeInteger(n) && n >= 0;
const text = v => typeof v === 'string' && v.trim().length > 0;

function fromNode({ node }) {
    if (node?.__typename !== 'Comment' || node.depth !== 0 || node.is_hidden_by_viewer ||
        !count(node.created_time) || !node.created_time) throw Error('Invalid comment');
    const feedback = node.feedback;
    const reactions = {};
    const edges = feedback?.top_reactions?.edges;
    let total = 0;
    for (const edge of edges || []) {
        const key = reactionNames[edge.node?.id];
        if (!count(edge.reaction_count)) throw Error('Invalid reactions');
        if (key) reactions[key] = edge.reaction_count;
        total += edge.reaction_count;
    }
    const exact = feedback?.reactors?.count_reduced;
    return { id: node.id, text: node.body?.text ?? '', created_at: new Date(node.created_time * 1000).toISOString(),
        author: node.author, reply_count: feedback?.replies_fields?.total_count ?? feedback?.replies_fields?.count,
        reaction_count: /^\d+$/.test(exact) ? Number(exact) : edges?.length ? total : null, reactions };
}

function matches(story, path) {
    if (!text(story?.permalink_url)) return false;
    const link = new URL(story.permalink_url);
    const clean = value => value.replace(/\/$/, '').replace('/permalink/', '/posts/');
    return /^(?:www\.)?facebook\.com$/i.test(link.hostname) && clean(link.pathname) === clean(path);
}

function parseComments(html, target) {
    const path = new URL(target.url).pathname;
    // Only accept the requested root story. Recent-post cards can have their own comment connections.
    for (const match of html.matchAll(/<script\b[^>]*\btype="application\/json"[^>]*>([\s\S]*?)<\/script>/gi)) {
        if (!match[1].includes('comment_list_renderer')) continue;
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
            const story = data.node_v2 || data.node;
            if (!matches(story, path)) continue;
            const feedback = story.comet_sections?.feedback?.story?.story_ufi_container?.story?.feedback_context
                ?.feedback_target_with_context?.comment_list_renderer?.feedback;
            const view = feedback?.comment_rendering_instance_for_feed_location;
            if (!view || !text(feedback.id) || feedback.id !== story.feedback?.id) continue;
            const token = view.selected_intent?.intent_token;
            const all = token === 'CHRONOLOGICAL_UNFILTERED_INTENT_V1';
            if (target.sort === 'all' ? !all : !['RANKED_SEO_INTENT_V1', 'RANKED_FILTERED_INTENT_V1'].includes(token)) continue;
            const feed = view.comments;
            const info = feed?.page_info;
            if (!Array.isArray(feed?.edges) || typeof info?.has_next_page !== 'boolean') continue;
            if (!feed.edges.length && feed.total_count !== 0) continue;
            return { comments: feed.edges.map(fromNode), has_next_page: info.has_next_page,
                cursor: info.has_next_page ? info.end_cursor : null };
        }
    }
    throw Error('No verified public comment connection');
}

async function readComments(target, proxy) {
    const { data, headers } = await axios.get(target.url, {
        httpsAgent: agentFor(proxy), proxy: false, maxRedirects: 0, responseType: 'text',
        maxContentLength: 6 * 1024 * 1024, signal: AbortSignal.timeout(9300),
        headers: { Accept: 'text/html', 'Accept-Language': 'en-US,en;q=0.9' }
    });
    if (!/^text\/html\b/i.test(headers['content-type'])) throw Error('Unexpected response');
    return parseComments(data, target);
}

function normalize(raw, target, direct = false) {
    if ((!direct && raw?.success !== true) || raw?.error || !Array.isArray(raw?.comments) ||
        typeof raw.has_next_page !== 'boolean' || (raw.sort && raw.sort !== target.sort) ||
        (target.feedback_id && raw.feedback_id && raw.feedback_id !== target.feedback_id)) throw Error('Invalid page');
    const cursor = raw.has_next_page ? raw.cursor : null;
    if ((raw.has_next_page && (!validCursor(cursor) || cursor === target.cursor)) ||
        (!raw.comments.length && (raw.has_next_page || raw.message || raw.total_count > 0))) throw Error('Invalid pagination');
    const seen = new Set();
    const comments = raw.comments.map(row => {
        if (!text(row?.id) || seen.has(row.id) || !text(row.created_at) || !Number.isFinite(Date.parse(row.created_at)) ||
            (row.text != null && typeof row.text !== 'string') || [row.reply_count, row.reaction_count].some(n =>
                n != null && !count(n))) throw Error('Invalid comment');
        seen.add(row.id);
        const reactions = {};
        for (const key of [...Object.values(reactionNames), 'thankful', 'pride', 'confused']) {
            if (count(row.reactions?.[key])) reactions[key] = row.reactions[key];
        }
        const author = row.author;
        return { id: row.id, text: row.text ?? '', created_at: row.created_at,
            stats: { replies: row.reply_count ?? null, total_reactions: row.reaction_count ?? null,
                reactions_breakdown: reactions },
            author: author ? { id: author.id || '', name: author.name || '',
                short_name: author.short_name || '', gender: author.gender || 'UNKNOWN' } : null };
    });
    const data = { target: target.feedback_id ? { feedback_id: target.feedback_id } : { url: target.url },
        cursor, has_more: raw.has_next_page, total_returned: comments.length, comments };
    return { data, cached: !direct && (raw.cached === true || raw.cached_at != null),
        credits_charged: direct ? 1 : raw.credits_charged };
}

module.exports = { readComments, parseComments, normalize };
