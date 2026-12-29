const { searchHandler } = require('../tiktok/search');
const { createAmazonLookup } = require('../services/amazon-orchestrator');
const { MARKETPLACE_MAP } = require('../scrapers/amazon');

const string = value => typeof value === 'string' ? value.trim() : '';

function targetFor(kind, params) {
    if (params.cache_max_age !== undefined) throw Error('Omit cache_max_age for Amazon requests.');
    if (kind === 'storefront') {
        const input = string(params.url);
        const match = input.match(/^https?:\/\/(?:www\.)?amazon\.com\/shop\/([a-z0-9_.-]+)(?:\/(?:ref=[^?#/]*)?)?(?:[?#].*)?$/i);
        if (!match || !/[a-z0-9]/i.test(match[1])) throw Error('Provide an Amazon creator storefront URL like https://www.amazon.com/shop/creator in url.');
        return { url: 'https://www.amazon.com/shop/' + match[1] };
    }
    const marketplace = params.marketplace === undefined ? 'us' : string(params.marketplace).toLowerCase();
    if (!Object.hasOwn(MARKETPLACE_MAP, marketplace)) throw Error('Set marketplace to us, uk, de, ca, fr, es, it, in, jp or au.');
    if (kind === 'product') {
        const asin = string(params.asin);
        if (!/^[a-z0-9]{10}$/i.test(asin)) throw Error('Provide a 10-character alphanumeric asin.');
        return { asin: asin.toUpperCase(), marketplace };
    }
    const keyword = string(params.keyword);
    if (!keyword || keyword.length > 500 || /[\x00-\x1f\x7f]/.test(keyword)) throw Error('Provide a keyword of 1 to 500 characters.');
    const page = params.page === undefined ? '1' : string(params.page);
    if (!/^[1-9]\d*$/.test(page) || !Number.isSafeInteger(Number(page))) throw Error('Set page to a positive whole number.');
    return { keyword, marketplace, page: Number(page) };
}

function amazonHandler(kind, options) {
    return searchHandler({
        endpoint: '/v1/amazon/' + kind, searchTarget: params => targetFor(kind, params),
        defaultLookup: createAmazonLookup(kind, options),
        logParams: ({ asin, marketplace, page, keyword }) => ({ asin, marketplace, page, keywordLength: keyword?.length })
    }, options);
}

module.exports = { amazonHandler, targetFor };
