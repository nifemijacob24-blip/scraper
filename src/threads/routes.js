const { searchHandler } = require('../tiktok/search');
const { createThreadsLookup, endpoints, threadsPrice } = require('../services/threads');

const string = value => typeof value === 'string' ? value.trim() : '';

function targetFor(kind, params) {
    const target = {};
    if (kind === 'profile' || kind === 'posts') {
        const handle = string(params.handle).replace(/^@/, '').toLowerCase();
        if (!/^(?!\.)(?!.*\.\.)[\w.]{1,30}(?<!\.)$/.test(handle)) {
            throw Error('Provide a Threads handle of 1 to 30 letters, digits, underscores or periods.');
        }
        target.handle = handle;
    } else if (kind === 'post') {
        const match = string(params.url).match(/^https?:\/\/(?:www\.)?threads\.(?:net|com)\/(@[\w.]{1,30}\/post|t)\/([\w-]{5,32})\/?(?:[?#].*)?$/i);
        if (!match) throw Error('Provide a Threads post URL with /@handle/post/code or /t/code in url.');
        target.url = 'https://www.threads.com/' + match[1] + '/' + match[2];
    } else {
        const query = string(params.query);
        if (!query || query.length > 500 || /[\x00-\x1f\x7f]/.test(query)) throw Error('Provide a query of 1 to 500 characters.');
        target.query = query;
    }
    if (kind === 'search') {
        for (const field of ['start_date', 'end_date']) {
            if (params[field] === undefined) continue;
            const day = string(params[field]);
            if (/^\d{4}-\d{2}-\d{2}$/.test(day) && Number.isFinite(Date.parse(day)) &&
                new Date(day).toISOString().startsWith(day) && !(target.start_date > day)) target[field] = day;
            else throw Error('Use YYYY-MM-DD for start_date and end_date in chronological order.');
        }
    }
    if (['post', 'posts', 'search'].includes(kind)) {
        if (params.trim !== undefined && !['true', 'false'].includes(params.trim)) throw Error('Use true or false for trim.');
        target.trim = params.trim ?? 'false';
    }
    if (params.cache_max_age !== undefined) {
        if (!['profile', 'post'].includes(kind)) throw Error('Omit cache_max_age for this Threads endpoint.');
        if (!['1d', '3d', '7d', '14d', '30d'].includes(params.cache_max_age)) throw Error('Invalid cache_max_age.');
        target.cache_max_age = params.cache_max_age;
    }
    return target;
}

function threadsHandler(kind, options) {
    return searchHandler({
        endpoint: endpoints[kind], searchTarget: params => targetFor(kind, params),
        defaultLookup: createThreadsLookup(kind, options),
        freshCost: () => threadsPrice(kind),
        logParams: ({ query, trim, cache_max_age, start_date, end_date }) =>
            ({ queryLength: query?.length, trim, cache_max_age, start_date, end_date })
    }, options);
}

module.exports = { threadsHandler, targetFor };
