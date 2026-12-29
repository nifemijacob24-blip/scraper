const { searchHandler } = require('../tiktok/search');
const { endpoints, createZillowLookup } = require('../services/zillow');
const { propertyLink, validId } = require('../scrapers/zillow');

function targetFor(kind, params) {
    if (params.cache_max_age !== undefined) throw Error('Omit cache_max_age for Zillow requests.');
    if (kind === 'search') {
        const location = typeof params.location === 'string' && params.location.trim();
        if (!location || location.length > 200 || /[\x00-\x1f\x7f]/.test(location) || !/[\p{L}\d]/u.test(location)) {
            throw Error('Enter a city, ZIP code, county or neighborhood in location.');
        }
        // The upstream search accepts a limit, but no page or offset.
        if (params.page !== undefined && params.page !== '1') throw Error('Zillow search returns up to 25 listings. Omit page or set it to 1 and narrow the location for more specific results.');
        return { location, page: 1 };
    }
    const id = typeof params.zpid === 'string' && params.zpid.trim();
    const link = propertyLink(params.url);
    if ((params.url !== undefined && !link) || (params.zpid !== undefined && !validId(id)) ||
        (!link && !id) || (link && id && link.zpid !== id)) {
        throw Error('Provide a numeric zpid or a Zillow homedetails URL in url. If both are supplied, the IDs must match.');
    }
    return link || { zpid: id, url: 'https://www.zillow.com/homedetails/property/' + id + '_zpid/' };
}

function zillowHandler(kind, options) {
    return searchHandler({
        endpoint: endpoints[kind], defaultLookup: createZillowLookup(kind, options),
        searchTarget: params => targetFor(kind, params),
        logParams: target => kind === 'item' ? { zpid: target.zpid } :
            { locationLength: target.location.length, page: target.page }
    }, options);
}

module.exports = { targetFor, zillowHandler };
