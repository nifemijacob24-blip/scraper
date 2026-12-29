const validId = value => typeof value === 'string' && /^[1-9]\d{0,19}$/.test(value);
const text = value => typeof value === 'string' && !!value.trim();

function propertyLink(value) {
    if (!text(value) || value.length > 2048 || /[\\\x00-\x1f\x7f]/.test(value)) return;
    let link;
    try { link = new URL(value.trim()); } catch { return; }
    if (!/^https?:$/.test(link.protocol) || !/^(?:www\.|m\.)?zillow\.com$/.test(link.hostname) ||
        link.port || link.username || link.password) return;
    const match = /^\/homedetails\/(?:([^/]+)\/)?([1-9]\d{0,19})_zpid\/?$/.exec(link.pathname);
    if (!match) return;
    if (match[1]) {
        let slug;
        try { slug = decodeURIComponent(match[1]); } catch { return; }
        if (!/^[\p{L}\p{M}\d.,'()_#&+ -]+$/u.test(slug)) return;
    }
    return { zpid: match[2], url: 'https://www.zillow.com' + link.pathname.replace(/\/?$/, '/') };
}

function valid(condition) {
    if (!condition) throw Error('Incomplete Zillow result');
}

const sharedText = ['city', 'state', 'currency', 'image'];
const sharedNumbers = ['price', 'beds', 'baths', 'latitude', 'longitude', 'daysOnZillow', 'zestimate', 'rentZestimate'];
const schema = {
    search: {
        strings: [...sharedText, 'streetAddress', 'zipcode', 'brokerName', 'lotSizeUnit', 'propertyType', 'status'],
        numbers: [...sharedNumbers, 'livingArea', 'lotSize', 'taxAssessedValue', 'yearBuilt']
    },
    item: {
        strings: [...sharedText, 'title', 'addressLine', 'postalCode', 'county', 'homeType', 'homeStatus',
            'description', 'country', 'mlsName'],
        numbers: [...sharedNumbers, 'sqft', 'propertyTaxRate']
    }
};

function imageUrl(value) {
    valid(text(value));
    const url = new URL(value);
    valid(url.protocol === 'https:' && !url.username && !url.password && !url.port &&
        /(^|\.)(zillowstatic\.com|zillow\.com)$/.test(url.hostname));
    return value;
}

function listing(row, kind, target) {
    const zpid = Number.isSafeInteger(row?.zpid) ? String(row.zpid) : row?.zpid;
    valid(validId(zpid) && (!target.zpid || zpid === target.zpid));
    const link = propertyLink(row.url);
    valid(link?.zpid === zpid);
    const result = { zpid, url: link.url };
    for (const key of schema[kind].strings) {
        if (!Object.hasOwn(row, key)) continue;
        valid(row[key] == null || typeof row[key] === 'string');
        result[key] = row[key];
    }
    for (const key of schema[kind].numbers) {
        if (!Object.hasOwn(row, key)) continue;
        const value = row[key];
        valid(value == null || (Number.isFinite(value) && (key === 'latitude' ? Math.abs(value) <= 90 :
            key === 'longitude' ? Math.abs(value) <= 180 : value >= 0)));
        result[key] = value;
    }
    if (kind === 'search') {
        valid(text(result.streetAddress) || (text(result.city) && text(result.state) && text(result.zipcode)));
        const state = /,\s*([A-Za-z]{2})$/.exec(target.location)?.[1];
        if (state && result.state) valid(result.state.toUpperCase() === state.toUpperCase());
        if (/^\d{5}$/.test(target.location) && result.zipcode) valid(result.zipcode === target.location);
        if (row.isZillowOwned != null) {
            valid(typeof row.isZillowOwned === 'boolean');
            result.isZillowOwned = row.isZillowOwned;
        }
    } else {
        valid(text(result.addressLine) || text(result.title));
    }
    if (result.image) imageUrl(result.image);
    if (row.images != null) {
        valid(Array.isArray(row.images));
        result.images = row.images.map(image => kind === 'search' ? imageUrl(image) : { url: imageUrl(image?.url) });
    }
    return result;
}

function normalize(kind, raw, target) {
    const output = raw?.output;
    valid(output && !raw.error && raw.success !== false && !output.error);
    if (output.found === false && (!output.reason || output.reason === 'not_found')) {
        throw Object.assign(Error('Unavailable'), { statusCode: 404 });
    }
    const rows = output.data?.items;
    valid(output.found === true && Array.isArray(rows) && rows.length > 0 &&
        (kind === 'search' ? rows.length <= 25 : rows.length === 1));
    const listings = rows.map(row => listing(row, kind, target));
    valid(new Set(listings.map(row => row.zpid)).size === rows.length);
    const data = kind === 'item' ? listings[0] : {
        query: { location: target.location, page: target.page }, total_results_on_page: listings.length, listings
    };
    return { data, cached: raw.cached === true || raw.replayed === true || raw.credits_charged === 0 };
}

module.exports = { validId, propertyLink, normalize };
