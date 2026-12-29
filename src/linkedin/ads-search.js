const { searchHandler } = require('../tiktok/search');
const { endpoint, getAds } = require('../services/linkedin-ads-search');
const { validToken } = require('../scrapers/linkedin-ads-search');

const paginationError = 'Use the previous pagination_token as paginationToken or omit it to restart the ad search.';

function validDate(value) {
    return typeof value === 'string' && /^\d{4}-\d\d-\d\d$/.test(value) &&
        Number.isFinite(Date.parse(value)) && new Date(value).toISOString().slice(0, 10) === value;
}

function adsTarget(query, now = new Date()) {
    if (query.cache_max_age !== undefined) throw Error('LinkedIn ad search requires fresh results. Omit cache_max_age.');
    const target = {};
    for (const key of ['company', 'keyword']) {
        if (query[key] === undefined) continue;
        const value = typeof query[key] === 'string' && query[key].trim();
        if (!value || value.length > 500 || /[\x00-\x1f\x7f]/.test(value)) throw Error('Use 1 to 500 characters for each company or keyword.');
        target[key] = value;
    }
    if (query.companyId !== undefined) {
        const id = typeof query.companyId === 'string' && query.companyId.trim();
        if (!id || !/^[1-9]\d{0,19}$/.test(id)) throw Error('Provide a numeric LinkedIn companyId.');
        target.companyId = id;
    }
    if (!target.company && !target.keyword && !target.companyId) throw Error('Provide a company name, keyword or numeric companyId to search LinkedIn ads.');
    if (query.countries !== undefined) {
        const codes = typeof query.countries === 'string' && query.countries.split(',').map(s => s.trim().toUpperCase());
        if (!codes || !codes.every(code => /^[A-Z]{2}$/.test(code))) throw Error('Use comma-separated two-letter country codes in countries, such as US,CA.');
        target.countries = [...new Set(codes)].join(',');
    }
    const { startDate, endDate } = query;
    if (startDate !== undefined || endDate !== undefined) {
        const earliest = new Date(now);
        earliest.setUTCFullYear(now.getUTCFullYear() - 1);
        if (!validDate(startDate) || !validDate(endDate) || startDate > endDate ||
            startDate < earliest.toISOString().slice(0, 10) || endDate >= now.toISOString().slice(0, 10)) {
            throw Error('Supply startDate and endDate together as YYYY-MM-DD, from one year ago through yesterday, in order.');
        }
        Object.assign(target, { startDate, endDate });
    }
    const token = query.paginationToken ?? query.pagination_token;
    if (token !== undefined) {
        if (!validToken(token) || (query.pagination_token !== undefined && query.pagination_token !== token)) {
            throw Error(paginationError);
        }
        target.paginationToken = token;
    }
    return target;
}

function adsSearch(options) {
    return searchHandler({ endpoint, searchTarget: adsTarget, defaultLookup: getAds, paginationError,
        logParams: q => ({ byCompany: !!q.company, byId: !!q.companyId, keywordLength: q.keyword?.length,
            countries: q.countries, startDate: q.startDate, endDate: q.endDate, paginated: !!q.paginationToken })
    }, options);
}

module.exports = { adsTarget, adsSearch };
