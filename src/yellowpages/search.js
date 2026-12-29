const { searchHandler } = require('../tiktok/search');
const { endpoint, createYellowpagesLookup } = require('../services/yellowpages-search');

function clean(value) {
    if (typeof value !== 'string' || /[\x00-\x1f\x7f]/.test(value)) return;
    const trimmed = value.trim();
    if (trimmed.length <= 200) return trimmed;
}

function searchTarget(params) {
    if (params.cache_max_age !== undefined) throw Error('Omit cache_max_age for Yellow Pages search.');
    const term = clean(params.term);
    const location = clean(params.location);
    if (!term) throw Error('Provide a search term of 1 to 200 characters in term.');
    if (!location) throw Error('Provide a US city and state or ZIP code in location.');
    const page = params.page ?? '1';
    if (typeof page !== 'string' || !/^[1-9]\d*$/.test(page) || !Number.isSafeInteger(Number(page))) {
        throw Error('Set page to a positive whole number starting at 1.');
    }
    return { term, location, page: Number(page) };
}

function yellowpagesSearch(options) {
    return searchHandler({
        endpoint, searchTarget, defaultLookup: createYellowpagesLookup(options),
        logParams: ({ term, location, page }) => ({ termLength: term.length, locationLength: location.length, page })
    }, options);
}

module.exports = { yellowpagesSearch, searchTarget };
