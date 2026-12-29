const { searchHandler } = require('../tiktok/search');
const { routes, createTwitterLookup } = require('../services/twitter');

function twitterTarget(name, { url, handle, trim, cache_max_age, cursor }) {
    const config = routes[name];
    if (cursor !== undefined) throw Error('Omit cursor. This Twitter endpoint does not support pagination.');
    const target = {};
    if (cache_max_age !== undefined) {
        if (!config.cache) throw Error('Omit cache_max_age for this Twitter endpoint.');
        if (!['1d', '3d', '7d', '14d', '30d'].includes(cache_max_age)) throw Error('Invalid cache_max_age.');
        target.cache_max_age = cache_max_age;
    }
    if (trim !== undefined) {
        if (!config.trim) throw Error('Omit trim for this Twitter endpoint.');
        if (!['true', 'false'].includes(trim)) throw Error('Set trim to true or false.');
        target.trim = trim === 'true';
    }
    if (config.handle) {
        const match = typeof handle === 'string' && handle.trim().match(/^@?([a-z0-9_]{1,15})(?:\?.*)?$/i);
        if (!match) throw Error('Provide an X or Twitter handle in handle, using 1–15 letters, digits or underscores.');
        return { ...target, handle: match[1] };
    }
    const input = typeof url === 'string' && url.length <= 4096 && url.trim().split(/[?#]/)[0];
    const match = input && input.match(/^https?:\/\/(?:(?:www|mobile|m)\.)?(?:x|twitter)\.com(\/[^\\\s]+)$/i);
    const path = match && match[1];
    if (config.community) {
        const community = path && path.match(/^\/i\/communities\/([1-9]\d{0,19})\/?$/);
        if (!community) throw Error('Provide a community URL in url, such as https://x.com/i/communities/123.');
        return { ...target, url: input, id: community[1] };
    }
    const tweet = path && path.match(/^\/([a-zA-Z0-9_]{1,15}|i\/web)\/status(?:es)?\/([1-9]\d{0,19})(?:\/(?:photo|video)\/[1-4])?\/?$/);
    if (!tweet) throw Error('Provide a tweet URL in url, such as https://x.com/NASA/status/123.');
    const author = ['i', 'i/web'].includes(tweet[1]) ? undefined : tweet[1];
    return { ...target, url: input, id: tweet[2], author };
}

function twitterHandler(name, options) {
    return searchHandler({ endpoint: routes[name].endpoint, searchTarget: q => twitterTarget(name, q),
        defaultLookup: createTwitterLookup(name),
        logParams: ({ trim, cache_max_age }) => ({ trim, cache_max_age }) }, options);
}

module.exports = { twitterTarget, twitterHandler };
