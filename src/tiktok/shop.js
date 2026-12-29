const { searchHandler } = require('./search');
const { endpoints, createShopLookup } = require('../services/tiktok-shop');

function shopLink(value, store) {
    const url = typeof value === 'string' && value.length <= 4096 && value.trim().split(/[?#]/)[0];
    const match = url && url.match(/^https?:\/\/(?:(?:www|shop|m)\.)?tiktok\.com\/(shop\/pdp|shop\/store|view\/product)\/(?:[\w%-]+\/)?([1-9]\d{9,19})\/?$/i);
    if (!match || (match[1].toLowerCase() === 'shop/store') !== store) {
        throw Error(store ? 'Provide a TikTok Shop store URL in url.' : 'Provide a TikTok Shop product URL in url.');
    }
    return { url, id: match[2] };
}

function shopTarget(name, { url, product_id, region = 'US', page, cursor, sort_by = 'top', query, cache_max_age }) {
    if (cache_max_age !== undefined) throw Error('TikTok Shop requires fresh results. Omit cache_max_age.');
    if (typeof region !== 'string' || !/^[a-z]{2}$/i.test(region.trim())) {
        throw Error('Set region to a two-letter country code such as US or NG.');
    }
    region = region.trim().toUpperCase();
    if (name === 'product') {
        if (page !== undefined || cursor !== undefined) throw Error('Product details do not support page or cursor.');
        return { ...shopLink(url, false), region };
    }
    if (name === 'products') {
        if (page !== undefined) throw Error('Omit page. Use the cursor from the previous store page.');
        if (cursor !== undefined && (typeof cursor !== 'string' || !/^[^\s\x00-\x1f\x7f]{1,8192}$/.test(cursor))) {
            throw Error('Use the cursor from the previous page, or omit cursor to start over.');
        }
        if (typeof sort_by !== 'string' || !['top', 'new_releases'].includes(sort_by.toLowerCase())) {
            throw Error('Set sort_by to top or new_releases.');
        }
        return { ...shopLink(url, true), sort_by: sort_by.toLowerCase(), region, cursor };
    }
    if (cursor !== undefined) throw Error('Omit cursor. Use page starting at 1.');
    if (page !== undefined && (typeof page !== 'string' || !/^[1-9]\d*$/.test(page) || !Number.isSafeInteger(Number(page)))) {
        throw Error('Set page to a positive whole number starting at 1.');
    }
    page = Number(page ?? 1);
    if (name === 'search') {
        if (typeof query !== 'string' || !query.trim() || query.trim().length > 500) {
            throw Error('Provide a non-empty query of up to 500 characters.');
        }
        return { query: query.trim(), region, page };
    }
    const link = url === undefined ? undefined : shopLink(url, false);
    if ((!link && product_id === undefined) || (product_id !== undefined &&
        (typeof product_id !== 'string' || !/^[1-9]\d{9,19}$/.test(product_id.trim())))) {
        throw Error('Provide a TikTok Shop product URL in url or a numeric product_id.');
    }
    const id = product_id?.trim() || link.id;
    if (link && link.id !== id) throw Error('Use the same product ID in url and product_id.');
    return { id, product_id: product_id?.trim(), url: link?.url, region, page };
}

function shopHandler(name, options) {
    return searchHandler({ endpoint: endpoints[name], searchTarget: q => shopTarget(name, q),
        defaultLookup: createShopLookup(name),
        logParams: ({ region, page, sort_by, query, cursor }) => ({
            region, page, sort_by, queryLength: query?.length, paginated: !!cursor || page > 1
        }), paginationError: name === 'products' ? 'Invalid or expired cursor. Restart pagination.' :
            'Set page to a positive whole number starting at 1.'
    }, options);
}

module.exports = { shopTarget, shopHandler };
