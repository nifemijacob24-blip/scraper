const axios = require('axios');
const cheerio = require('cheerio');
const { agentFor } = require('../services/instagram-basic-profile');

const base = 'https://www.linkedin.com/ad-library/';
const validToken = value => typeof value === 'string' && /^[^\s\x00-\x1f\x7f]{1,4096}$/.test(value);
const clean = value => value?.replace(/\s+/g, ' ').trim() || null;

function publicParams(target) {
    const params = {};
    if (target.company) params.accountOwner = target.company;
    if (target.keyword) params.keyword = target.keyword;
    if (target.companyId) params.companyIds = target.companyId;
    if (target.countries) params.countries = target.countries;
    if (target.startDate) Object.assign(params, { dateOption: 'custom-date-range',
        startdate: target.startDate, enddate: target.endDate });
    if (target.paginationToken) params.paginationToken = target.paginationToken;
    return params;
}

function preview($, element) {
    const card = $(element).find('.base-ad-preview-card');
    const href = card.find('a[href*="/ad-library/detail/"]').first().attr('href');
    const id = href?.match(/^(?:https:\/\/www\.linkedin\.com)?\/ad-library\/detail\/(\d+)\/?(?:[?#].*)?$/)?.[1];
    const label = card.attr('aria-label')?.match(/^(.+), ([^,]+), View details$/i);
    if (card.length !== 1 || !id || !label) throw Error('Incomplete ad card');
    const images = card.find('img.ad-preview__dynamic-dimensions-image').map((_, el) =>
        $(el).attr('data-delayed-url') || $(el).attr('src')).get().filter(src => /^https:\/\/[\w.-]+\.licdn\.com\//.test(src));
    const carousel = /carousel/i.test(label[2]);
    const company = card.find('a[href*="/company/"]').first().attr('href');
    const page = company && new URL(company, base);
    return {
        id, advertiser: clean(label[1]), adType: label[2],
        advertiserLinkedinPage: page?.origin === 'https://www.linkedin.com' ? page.origin + page.pathname : null,
        headline: clean(card.find('.sponsored-content-headline h2, h2, [data-tracking-control-name$="_carousel_item_title"]').first().text()),
        description: clean(card.find('.commentary__content, .sponsored-message__content').first().text()),
        image: carousel ? null : images[0], carouselImages: carousel ? images : [],
        cta: clean(card.find('.sponsored-content-headline button').first().text())
    };
}

function parseAds(html, target) {
    const $ = cheerio.load(html);
    const items = $('.search-result-item');
    let totalAds = null;
    if (target.paginationToken) {
        // The normal search document ignores the token and repeats page one.
        if ($('#search-form, link[rel="canonical"]').length) throw Error('Unexpected first page');
    } else {
        const link = new URL($('link[rel="canonical"]').attr('href') || '', base);
        if (link.origin + link.pathname !== base + 'search' ||
            Object.entries(publicParams(target)).some(([key, value]) => link.searchParams.get(key) !== value)) {
            throw Error('Mismatched filters');
        }
        const headings = $('main h1, main h2, main h3').map((_, el) => clean($(el).text())).get();
        if (!items.length && headings.includes('No results found')) {
            return { totalAds: 0, ads: [], isLastPage: true };
        }
        const total = headings.map(h => h.match(/^([\d,]+) ads? match(?:es)? your search criteria/i)).find(Boolean);
        if (!total) throw Error('Missing result count');
        totalAds = Number(total[1].replace(/,/g, ''));
    }
    const meta = $('#paginationMetadata').html()?.trim().replace(/^<!--|-->$/g, '');
    if (!meta || !items.length) throw Error('Missing public results');
    const { isLastPage, paginationToken } = JSON.parse(meta);
    return { totalAds, isLastPage, paginationToken, ads: items.toArray().map(el => preview($, el)) };
}

async function readAds(target, proxy) {
    const path = target.paginationToken ? 'searchPaginationFragment' : 'search';
    const { data } = await axios.get(base + path, {
        params: publicParams(target), httpsAgent: agentFor(proxy), proxy: false,
        maxRedirects: 0, maxContentLength: 4 * 1024 * 1024, signal: AbortSignal.timeout(9400),
        headers: { Accept: 'text/html', 'Accept-Language': 'en-US,en;q=0.9' }
    });
    return parseAds(data, target);
}

function normalize(raw, target, direct = false) {
    const total = raw?.totalAds ?? null;
    const token = raw?.isLastPage ? null : raw?.paginationToken;
    if (!Array.isArray(raw?.ads) || raw.error || (!direct && raw.success !== true) ||
        typeof raw.isLastPage !== 'boolean' || (!target.paginationToken && total === null) ||
        (total !== null && (!Number.isSafeInteger(total) || total < raw.ads.length)) ||
        (!raw.isLastPage && (!validToken(token) || token === target.paginationToken)) ||
        (!raw.ads.length && (!raw.isLastPage || raw.message || (!target.paginationToken && total !== 0)))) {
        throw Error('Invalid ad page');
    }
    const seen = new Set();
    for (const ad of raw.ads) {
        const name = ad?.advertiser || ad?.poster;
        if (typeof ad?.id !== 'string' || !/^[1-9]\d{0,19}$/.test(ad.id) || seen.has(ad.id) ||
            typeof name !== 'string' || !name.trim() ||
            (![ad.headline, ad.description, ad.image, ad.video].some(v => typeof v === 'string' && v.trim()) &&
                !(Array.isArray(ad.carouselImages) && ad.carouselImages.length))) throw Error('Invalid ad');
        seen.add(ad.id);
    }
    const ads = raw.ads.map(ad => ({
        id: ad.id || "",
        advertiser: {
            name: ad.advertiser || ad.poster || "",
            linkedin_page: ad.advertiserLinkedinPage || null,
            promoted_by: ad.promotedBy || null
        },
        content: {
            ad_type: ad.adType || "Unknown",
            headline: ad.headline || null,
            description: ad.description || null,
            image_url: ad.image || null,
            video_url: ad.video || null,
            carousel_images: Array.isArray(ad.carouselImages) ? ad.carouselImages : [],
            cta_text: ad.cta || null,
            destination_url: typeof ad.destinationUrl === 'string' ? ad.destinationUrl.split('?')[0] : null
        },
        performance: {
            total_impressions: ad.totalImpressions ?? null,
            impressions_by_country: Array.isArray(ad.impressionsByCountry) ? ad.impressionsByCountry : []
        },
        duration: {
            start_date: ad.startDate || null,
            end_date: ad.endDate || null,
            duration_text: ad.adDuration || null
        },
        targeting: ad.targeting ? {
            language: ad.targeting.language || null,
            location: ad.targeting.location || null,
            company_exclusion: ad.targeting.company || null
        } : null
    }));
    const data = { total_ads: total, has_more: !raw.isLastPage, pagination_token: token, ads };
    return { data, cached: !direct && (raw.cached === true || raw.cached_at != null),
        credits_charged: direct ? 1 : raw.credits_charged };
}

module.exports = { validToken, publicParams, parseAds, readAds, normalize };
