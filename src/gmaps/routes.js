const { searchHandler } = require('../tiktok/search');
const { placeUrl } = require('../scrapers/gmaps');
const { endpoints, sortNames, createMapsLookup } = require('../services/gmaps');

function targetFor(kind, params) {
    if (params.cache_max_age !== undefined) throw Error('Omit cache_max_age for Google Maps requests.');
    const search = kind === 'search';
    const max = search ? 50 : 10;
    const raw = params.limit ?? String(max);
    if (typeof raw !== 'string' || !/^[1-9]\d*$/.test(raw) || Number(raw) > max) {
        throw Error(search ? 'Use a whole number from 1 to 50 for the search limit.' : 'Use a whole number from 1 to 10 for the reviews limit.');
    }
    const limit = Number(raw);
    if (search) {
        const query = typeof params.query === 'string' && params.query.trim();
        const location = params.location ?? '';
        if (!query || query.length > 500 || /[\x00-\x1f\x7f]/.test(query)) throw Error('Provide a query of 1 to 500 characters.');
        if (typeof location !== 'string' || location.length > 200 || /[\x00-\x1f\x7f]/.test(location)) {
            throw Error('Use up to 200 characters for location.');
        }
        return { query, location: location.trim(), limit };
    }
    const url = placeUrl(params.url);
    if (!url) throw Error('Provide a full Google Maps place URL in url.');
    const sort = params.sort === undefined ? 'newest' : typeof params.sort === 'string' && params.sort.trim().toLowerCase();
    if (!Object.hasOwn(sortNames, sort)) throw Error('Set sort to newest, relevant, highest or lowest.');
    return { url, sort, limit };
}

function mapsHandler(kind, options) {
    return searchHandler({
        endpoint: endpoints[kind], searchTarget: params => targetFor(kind, params),
        defaultLookup: createMapsLookup(kind, options),
        logParams: target => kind === 'search' ?
            { queryLength: target.query.length, locationLength: target.location.length, limit: target.limit } :
            { sort: target.sort, limit: target.limit }
    }, options);
}

module.exports = { targetFor, mapsHandler };
