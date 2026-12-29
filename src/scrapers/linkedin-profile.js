const axios = require('axios');
const cheerio = require('cheerio');
const { agentFor } = require('../services/instagram-basic-profile');

const clean = s => s?.replace(/\s+/g, ' ').trim();
const list = x => Array.isArray(x) ? x : x ? [x] : [];
const imageUrl = x => typeof x === 'string' ? x : x?.contentUrl;
const sameProfile = (a, b) => typeof a === 'string' &&
    decodeURI(a.split(/[?#]/)[0].replace(/\/$/, '')).toLowerCase() === decodeURI(b).toLowerCase();

function parseProfile(html, target) {
    const $ = cheerio.load(html);
    const heading = clean($('h1').first().text());
    if (!heading || !sameProfile($('link[rel="canonical"]').attr('href'), target.url) ||
        /checkpoint|security verification|authwall|captcha/i.test($('title').text())) throw Error('No public profile');
    const nodes = [];
    for (const el of $('script[type="application/ld+json"]').toArray()) {
        let json;
        try { json = JSON.parse($(el).text()); } catch { continue; }
        for (const node of list(json)) nodes.push(node, ...list(node?.['@graph']));
    }
    const p = nodes.find(x => x?.['@type'] === 'Person' && sameProfile(x.url, target.url));
    if (!p || clean(p.name) !== heading) throw Error('Unexpected profile');
    const follows = list(p.interactionStatistic).find(s => /\/FollowAction$/.test(s.interactionType));
    const history = [...list(p.worksFor), ...list(p.alumniOf)];
    const isSchool = org => org['@type'] === 'EducationalOrganization' || org.url?.includes('/school/');
    const recentPosts = [];
    $('.profile-activity-card').each((_, el) => {
        const card = $(el);
        const link = card.find('a[href*="/posts/"]').first().attr('href')?.split('?')[0];
        const title = clean(card.find('.base-main-card__title').first().text());
        if (!title || !link?.startsWith('https://www.linkedin.com/posts/')) return;
        recentPosts.push({ title, link, activityType: clean(card.find('.base-main-card__subtitle').first().text()),
            image: card.find('img').first().attr('data-delayed-url') });
    });
    const articles = nodes.filter(x => x?.['@type'] === 'Article' && sameProfile(x.author?.url, target.url))
        .map(x => ({ ...x, image: imageUrl(x.image) }));
    return { name: heading, url: p.url, location: p.address?.addressLocality, image: imageUrl(p.image),
        followers: follows?.userInteractionCount, about: p.description, recentPosts, articles,
        connections: clean($('.top-card-layout').text()).match(/([\d,]+\+?) connections\b/i)?.[1],
        experience: history.filter(x => !isSchool(x)), education: history.filter(isSchool) };
}

async function readProfile(target, proxy) {
    const { data, headers } = await axios.get(target.url, {
        httpsAgent: agentFor(proxy), proxy: false, maxRedirects: 0, responseType: 'text',
        signal: AbortSignal.timeout(9400), maxContentLength: 3 * 1024 * 1024, headers: { Accept: 'text/html' }
    });
    if (!/^text\/html\b/i.test(headers['content-type'])) throw Error('Unexpected document');
    return parseProfile(data, target);
}

function normalize(payload, target, direct = false) {
    if ((!direct && payload?.success !== true) || payload?.error ||
        typeof payload?.name !== 'string' || !payload.name.trim() ||
        ((direct || payload.url != null) && !sameProfile(payload.url, target.url)) ||
        !Number.isSafeInteger(payload.followers) || payload.followers < 0 ||
        !(payload.location || payload.about || payload.experience?.length || payload.education?.length)) {
        throw Error('Incomplete profile');
    }
    const data = {
        name: payload.name || null,
        image: payload.image || null,
        location: payload.location || null,
        followers: payload.followers,
        connections: payload.connections || null,
        about: payload.about || null,
        url: target.url,
        recentPosts: Array.isArray(payload.recentPosts)
            ? payload.recentPosts.map(post => ({
                title: post.title || "",
                activityType: post.activityType || "",
                link: post.link || "",
                image: post.image || null
            }))
            : [],

        experience: Array.isArray(payload.experience)
            ? payload.experience.map(exp => ({
                company: exp.name || null,
                url: exp.url || null,
                location: exp.location || null
            }))
            : [],
        education: Array.isArray(payload.education)
            ? payload.education.map(edu => ({
                school: edu.name || null,
                url: edu.url || null,
                startYear: edu.member?.startDate || null,
                endYear: edu.member?.endDate || null
            }))
            : [],
        articles: Array.isArray(payload.articles)
            ? payload.articles.map(art => ({
                headline: art.headline || "",
                datePublished: art.datePublished || null,
                image: art.image || null,
                body: art.articleBody || ""
            }))
            : [],
        recommendations: Array.isArray(payload.recommendations)
            ? payload.recommendations.map(rec => ({
                name: rec.name || "",
                link: rec.link || "",
                text: rec.text || ""
            }))
            : [],
        similarProfiles: Array.isArray(payload.similarProfiles)
            ? payload.similarProfiles.map(sim => ({
                name: sim.name || "",
                link: sim.link || "",
                image: sim.image || null
            }))
            : []
    };
    return { data, cached: !direct && (payload.cached === true || payload.cached_at != null),
        credits_charged: direct ? 1 : payload.credits_charged };
}

module.exports = { readProfile, parseProfile, normalize };
