const axios = require('axios');
const cheerio = require('cheerio');
const { agentFor } = require('../services/instagram-basic-profile');

function postUrl(value) {
    if (typeof value !== 'string' || value.length > 4096 ||
        !/^https?:\/\/(?:(?:www|[a-z]{2})\.)?linkedin\.com\//i.test(value.trim())) return;
    let path;
    try { path = decodeURIComponent(new URL(value).pathname).replace(/\/$/, ''); } catch { return; }
    if (!/^\/(?:posts\/[\p{L}\p{M}\d_.~-]+-(?:activity|ugcPost|share)-[1-9]\d{0,19}(?:-[\w-]+)?|pulse\/[\p{L}\p{M}\d_.~-]+|feed\/update\/urn:li:(?:activity|share|ugcPost):[1-9]\d{0,19})$/u.test(path)) return;
    return 'https://www.linkedin.com' + encodeURI(path);
}

function identity(url) {
    const path = new URL(url).pathname;
    if (path.startsWith('/pulse/')) return path;
    const match = /(?:-|:)(activity|ugcPost|share)[-:]([1-9]\d{0,19})(?:-[\w-]+)?$/.exec(path);
    return match && match[1] + ':' + match[2];
}

function count(node, action) {
    const stats = node?.interactionStatistic;
    return (Array.isArray(stats) ? stats : [stats]).find(x =>
        x?.interactionType?.endsWith('/' + action))?.userInteractionCount;
}

function parsePost(html, target) {
    const $ = cheerio.load(html);
    const url = postUrl($('link[rel="canonical"]').attr('href'));
    if (!url || identity(url) !== identity(target.url) ||
        /security verification|authwall|captcha/i.test($('title').text())) throw Error('Unexpected page');
    const nodes = [];
    for (const el of $('script[type="application/ld+json"]').toArray()) {
        let json;
        try { json = JSON.parse($(el).text()); } catch { continue; }
        nodes.push(...(Array.isArray(json) ? json : json?.['@graph'] || [json]));
    }
    const node = nodes.find(x => ['VideoObject', 'SocialMediaPosting', 'Article'].includes(x?.['@type']) &&
        postUrl(x['@id'] || x.url) === url);
    if (!node || [false, 'false'].includes(node.isAccessibleForFree)) throw Error('Unavailable public data');
    const author = node.author || node.creator;
    const comments = [];
    $('.comment').each((_, el) => {
        const actor = $(el).find('a[data-tracking-control-name$="comment_actor-name"]').first();
        const text = $(el).find('p.attributed-text-segment-list__content').first().text().trim();
        const link = actor.attr('href')?.split('?')[0];
        if (actor.text().trim() && text) comments.push({ author: actor.text().trim(), text,
            linkedinUrl: /^https:\/\/(?:[a-z]+\.)?linkedin\.com\/(?:in|company)\//.test(link) ? link : '' });
    });
    if (!comments.length && Array.isArray(node.comment)) {
        for (const c of node.comment) {
            const person = c.author || c.creator;
            if (person?.name && c.text) comments.push({ author: person.name, text: c.text, linkedinUrl: person.url });
        }
    }
    const article = node['@type'] === 'Article';
    const body = article ? $('.article-main__content').first() :
        $('[data-test-id="main-feed-activity-card__commentary"]').first();
    body.find('br').replaceWith('\n');
    if (article) body.find('p, li, h2, h3, blockquote').after('\n');
    const description = body.text().trim() || node.articleBody || (article ? '' : node.description || node.text);
    return { url, name: node.name || $('meta[property="og:title"]').attr('content'), headline: node.headline,
        description, datePublished: node.datePublished, comments,
        author: { name: author?.name, url: author?.url, followers: count(author, 'FollowAction') },
        likeCount: count(node, 'LikeAction'), commentCount: node.commentCount ?? count(node, 'CommentAction') };
}

async function readPost(target, proxy) {
    const { data, headers } = await axios.get(target.url, {
        httpsAgent: agentFor(proxy), proxy: false, maxRedirects: 0, responseType: 'text',
        signal: AbortSignal.timeout(9400), maxContentLength: 3 * 1024 * 1024, headers: { Accept: 'text/html' }
    });
    if (!/^text\/html\b/i.test(headers['content-type'])) throw Error('Unexpected document');
    return parsePost(data, target);
}

function normalize(payload, target, direct = false) {
    const url = postUrl(payload?.url);
    if ((!direct && payload?.success !== true) || payload?.error || !url || identity(url) !== identity(target.url) ||
        typeof payload.author?.name !== 'string' || !payload.author.name.trim() ||
        typeof payload.description !== 'string' || !payload.description.trim() ||
        typeof payload.datePublished !== 'string' || !Number.isFinite(Date.parse(payload.datePublished)) ||
        [payload.likeCount, payload.commentCount, payload.author.followers].some(n =>
            n != null && (!Number.isSafeInteger(n) || n < 0))) throw Error('Incomplete post');
    const data = {
        url,
        title: payload.name || "",
        headline: payload.headline || "",
        text: payload.description || "",
        date_published: payload.datePublished || null,
        author: payload.author ? {
            name: payload.author.name || "",
            url: payload.author.url || "",
            followers: payload.author.followers ?? null
        } : null,
        stats: {
            likes: payload.likeCount ?? null,
            comments: payload.commentCount ?? null
        },
        comments: Array.isArray(payload.comments)
            ? payload.comments.map(c => ({
                author: c.author || "",
                text: c.text || "",
                url: c.linkedinUrl || ""
            }))
            : [],
        more_articles: Array.isArray(payload.moreArticles)
            ? payload.moreArticles.map(a => ({
                title: a.title || "",
                url: a.link || "",
                date_published: a.datePublished || "",
                description: a.description || "",
                stats: {
                    likes: a.reactionCount ?? null,
                    comments: a.commentCount ?? null
                }
            }))
            : []
    };
    return { data, cached: !direct && (payload.cached === true || payload.cached_at != null),
        credits_charged: direct ? 1 : payload.credits_charged };
}

module.exports = { postUrl, parsePost, readPost, normalize };
