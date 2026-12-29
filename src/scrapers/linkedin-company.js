const axios = require('axios');
const cheerio = require('cheerio');
const { agentFor } = require('../services/instagram-basic-profile');

const clean = s => s.replace(/\s+/g, ' ').trim();
function slug(url) {
    if (typeof url !== 'string') return;
    const match = /^https:\/\/(?:(?:www|[a-z]{2})\.)?linkedin\.com\/company\/([^/?#]+)\/?(?:[?#].*)?$/i.exec(url);
    if (match) return decodeURIComponent(match[1]).toLowerCase();
}

function parseCompany(html, target) {
    const $ = cheerio.load(html);
    const canonical = slug($('link[rel="canonical"]').attr('href'));
    const requested = slug(target.url);
    const urn = $('.top-card-layout [data-semaphore-content-urn]').first().attr('data-semaphore-content-urn');
    const id = /^urn:li:organization:([1-9]\d{0,19})$/.exec(urn)?.[1];
    if (!canonical || !id || (/^\d+$/.test(requested) ? id !== requested : canonical !== requested) ||
        /checkpoint|security verification|authwall|captcha/i.test($('title').text())) throw Error('Unexpected company');
    const nodes = [];
    for (const el of $('script[type="application/ld+json"]').toArray()) {
        let json;
        try { json = JSON.parse($(el).text()); } catch { continue; }
        nodes.push(...(Array.isArray(json) ? json : json?.['@graph'] || [json]));
    }
    const org = nodes.find(x => x?.['@type'] === 'Organization' && slug(x.url) === canonical);
    if (!org?.name || clean(org.name) !== clean($('h1').first().text())) throw Error('Missing company');
    const field = key => clean($('[data-test-id="about-us__' + key + '"] dd').first().text());
    const image = el => el.attr('data-delayed-url') || el.attr('src');
    function cards(section, path) {
        const rows = [];
        $('a[data-tracking-control-name="' + section + '"]').each((_, el) => {
            const link = $(el).attr('href')?.split('?')[0];
            if (!link || !/^https:\/\/(?:[a-z]+\.)?linkedin\.com\//i.test(link) ||
                !new URL(link).pathname.startsWith(path)) return;
            const card = $(el).closest('.base-card');
            const name = clean(card.find('.base-search-card__title, h3').first().text());
            if (name) rows.push({ name, link, title: clean(card.find('.base-search-card__subtitle, h4').first().text()),
                image: image(card.find('img').first()) });
        });
        return rows;
    }
    const address = org.address;
    const founded = field('foundedOn');
    return {
        id, name: clean(org.name), description: org.description, slogan: org.slogan,
        employeeCount: org.numberOfEmployees?.value, website: typeof org.sameAs === 'string' ? org.sameAs : null,
        logo: org.logo?.contentUrl, coverImage: image($('.top-card-layout .cover-img__image').first()),
        industry: field('industry'), size: field('size'), headquarters: field('headquarters'),
        type: field('organizationType'), founded: /^\d{4}$/.test(founded) ? Number(founded) : null,
        specialties: field('specialties').split(/,\s*/).filter(Boolean),
        location: address && { city: address.addressLocality, state: address.addressRegion, country: address.addressCountry },
        posts: nodes.filter(x => x?.['@type'] === 'SocialMediaPosting' && slug(x.author?.url) === canonical && x.url),
        employees: cards('org-employees', '/in/'), similarPages: cards('similar-pages', '/company/')
    };
}

async function readCompany(target, proxy) {
    const { data, headers } = await axios.get(target.url, {
        httpsAgent: agentFor(proxy), proxy: false, maxRedirects: 0, responseType: 'text',
        signal: AbortSignal.timeout(9400), maxContentLength: 3 * 1024 * 1024, headers: { Accept: 'text/html' }
    });
    if (!/^text\/html\b/i.test(headers['content-type'])) throw Error('Unexpected document');
    return parseCompany(data, target);
}

function normalize(payload, target, direct = false) {
    const requested = slug(target.url);
    if (!requested || (!direct && payload?.success !== true) || payload?.error ||
        typeof payload?.id !== 'string' || !/^[1-9]\d{0,19}$/.test(payload.id) ||
        (/^\d+$/.test(requested) ? requested !== payload.id : payload.url != null && slug(payload.url) !== requested) ||
        typeof payload.name !== 'string' || !payload.name.trim() ||
        !Number.isSafeInteger(payload.employeeCount) || payload.employeeCount < 0 ||
        !(payload.description || payload.industry || payload.website)) throw Error('Incomplete company');
    const data = {
        id: payload.id || null,
        name: payload.name || "",
        slogan: payload.slogan || null,
        description: payload.description || "",
        website: payload.website || null,
        logo: payload.logo || null,
        cover_image: payload.coverImage || null,
        industry: payload.industry || null,
        size: payload.size || null,
        employee_count: payload.employeeCount,
        founded: payload.founded || null,
        headquarters: payload.headquarters || null,
        type: payload.type || null,
        location: payload.location ? {
            city: payload.location.city || "",
            state: payload.location.state || "",
            country: payload.location.country || ""
        } : null,
        specialties: Array.isArray(payload.specialties) ? payload.specialties : [],
        funding: payload.funding ? {
            number_of_rounds: payload.funding.numberOfRounds ?? null,
            last_round: payload.funding.lastRound ? {
                type: payload.funding.lastRound.type || "",
                date: payload.funding.lastRound.date || null,
                amount: payload.funding.lastRound.amount || ""
            } : null,
            investors: Array.isArray(payload.funding.investors)
                ? payload.funding.investors.map(inv => ({
                    name: inv.name || "",
                    crunchbase_url: inv.crunchbaseUrl || "",
                    image: inv.image || null
                }))
                : []
        } : null,
        employees: Array.isArray(payload.employees)
            ? payload.employees.map(emp => ({
                name: emp.name || "",
                title: emp.title || "",
                link: emp.link || "",
                image: emp.image || null
            }))
            : [],
        posts: Array.isArray(payload.posts)
            ? payload.posts.map(post => ({
                url: post.url || "",
                date_published: post.datePublished || null,
                text: post.text || ""
            }))
            : [],
        similar_pages: Array.isArray(payload.similarPages)
            ? payload.similarPages.map(page => ({
                name: page.name || "",
                link: page.link || "",
                image: page.image || null
            }))
            : []
    };
    return { data, cached: !direct && (payload.cached === true || payload.cached_at != null),
        credits_charged: direct ? 1 : payload.credits_charged };
}

module.exports = { readCompany, parseCompany, normalize };
