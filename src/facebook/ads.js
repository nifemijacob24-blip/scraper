const { searchHandler } = require('../tiktok/search');
const { endpoints, createAdsLookup } = require('../services/facebook-ads');

const paginationError = 'Use the previous cursor unchanged or omit it to restart the ads search.';
const filters = {
    status: ['ACTIVE INACTIVE ALL', 'Use ACTIVE, INACTIVE or ALL for status.'],
    media_type: ['ALL IMAGE VIDEO MEME IMAGE_AND_MEME NONE', 'Use ALL, IMAGE, VIDEO, MEME, IMAGE_AND_MEME or NONE for media_type.'],
    sort_by: ['total_impressions relevancy_monthly_grouped', 'Use total_impressions or relevancy_monthly_grouped for sort_by.'],
    search_type: ['keyword_unordered keyword_exact_phrase', 'Use keyword_unordered or keyword_exact_phrase for search_type.'],
    ad_type: ['all political_and_issue_ads', 'Use all or political_and_issue_ads for ad_type.']
};

function idOf(value) {
    if (Number.isSafeInteger(value)) value = String(value);
    return typeof value === 'string' && /^[1-9]\d{0,24}$/.test(value.trim()) ? value.trim() : null;
}

function adId({ id, url }) {
    const error = Error('Provide a numeric ad id or a Facebook Ad Library URL containing the same id.');
    if (url === undefined) {
        if (!idOf(id)) throw error;
        return idOf(id);
    }
    if (typeof url !== 'string') throw error;
    let link;
    try { link = new URL(url); } catch { throw error; }
    const value = idOf(link.searchParams.get('id'));
    if (!/^https?:$/.test(link.protocol) || !/^(?:www\.|m\.)?facebook\.com$/i.test(link.host) ||
        link.username || link.password || !/^\/ads\/library\/?$/.test(link.pathname) ||
        !value || link.searchParams.getAll('id').length !== 1 || (id !== undefined && idOf(id) !== value)) throw error;
    return value;
}

function text(value) {
    return typeof value === 'string' && value.length <= 500 && !/[\x00-\x1f]/.test(value) && value.trim();
}

function adsTarget(kind, q) {
    const target = {};
    if (q.trim !== undefined && kind !== 'transcript') {
        if (!['true', 'false', true, false].includes(q.trim)) throw Error('Use true or false for trim.');
        target.trim = String(q.trim) === 'true';
    }
    if (kind === 'ad' || kind === 'transcript') {
        target.id = adId(q);
        if (q.cache_max_age !== undefined) {
            if (!['1d','3d','7d','14d','30d'].includes(q.cache_max_age)) throw Error('Invalid cache_max_age.');
            target.cache_max_age = q.cache_max_age;
        }
        return target;
    }
    if (q.cache_max_age !== undefined) throw Error('Omit cache_max_age for this Facebook endpoint.');
    if (kind === 'search') {
        if (!text(q.query)) throw Error('Provide a query of 1 to 500 characters.');
        target.query = text(q.query);
    } else {
        if (q.pageId !== undefined) target.pageId = idOf(q.pageId);
        if (q.companyName !== undefined) target.companyName = text(q.companyName);
        if (!target.pageId && !target.companyName || target.pageId === null ||
            (q.companyName !== undefined && !target.companyName)) throw Error('Provide a numeric pageId or a companyName.');
    }
    for (const [key, [choices, message]] of Object.entries(filters)) {
        if (q[key] === undefined || (kind === 'company' && ['search_type', 'ad_type'].includes(key))) continue;
        const value = text(q[key]);
        const choice = choices.split(' ').find(item => value && item.toLowerCase() === value.toLowerCase());
        if (!choice) throw Error(message);
        target[key] = choice;
    }
    for (const key of ['country', 'language']) {
        if (q[key] === undefined) continue;
        const value = text(q[key]);
        if (!value || !(/^[a-z]{2}$/i.test(value) || key === 'country' && /^ALL$/i.test(value))) throw Error('Use a two-letter language and a two-letter country or ALL.');
        target[key] = value.toUpperCase();
    }
    const dateError = 'Use YYYY-MM-DD for start_date and end_date in chronological order.';
    for (const key of ['start_date', 'end_date']) {
        const date = q[key];
        if (date === undefined) continue;
        if (typeof date !== 'string' || !/^\d{4}-\d\d-\d\d$/.test(date) || !Number.isFinite(Date.parse(date)) ||
            new Date(date).toISOString().slice(0, 10) !== date) throw Error(dateError);
        target[key] = date;
    }
    if (target.start_date > target.end_date) throw Error(dateError);
    if (q.cursor !== undefined) {
        if (typeof q.cursor !== 'string' || !q.cursor.trim() || q.cursor.length > 100000 || /[\x00-\x1f]/.test(q.cursor)) {
            throw Error(paginationError);
        }
        target.cursor = q.cursor;
    }
    return target;
}

function mountAds(app, options) {
    for (const [kind, endpoint] of Object.entries(endpoints)) {
        const list = kind === 'search' || kind === 'company';
        const handler = searchHandler({
            endpoint, includeBody: list, paginationError, searchTarget: q => adsTarget(kind, q),
            defaultLookup: createAdsLookup(kind, options),
            logParams: q => ({ id: q.id, pageId: q.pageId, queryLength: q.query?.length,
                country: q.country, paginated: !!q.cursor, trim: q.trim, cache_max_age: q.cache_max_age })
        }, options);
        if (!list) app.get(endpoint, handler);
        else app.all(endpoint, (req, res, next) => {
            if (req.method === 'GET' || req.method === 'POST') return handler(req, res, next);
            return res.set('Allow', 'GET, POST').status(405).json({ success: false, credits_charged: 0,
                error: 'Use GET or POST for ad searches.' });
        });
    }
}

module.exports = { mountAds, adsTarget };
