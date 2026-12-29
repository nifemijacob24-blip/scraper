const { endpoint, getComments } = require('../services/tiktok-comments');
const { searchHandler } = require('./search');

const { videoTarget } = require('./video-url');

function commentTarget({ url, trim = 'false', cursor = '0', cache_max_age }) {
    const video = videoTarget(url);
    if (typeof cursor !== 'string' || (!/^(0|[1-9]\d{0,14})$/.test(cursor) &&
        !(require('../services/getanyapi').apiKey() && require('../scrapers/tiktok-search').validCursor(cursor)))) {
        throw Error('Set cursor to the number from the previous page or omit it to start over.');
    }
    if (!['true', 'false'].includes(trim)) throw Error('Set trim to true or false.');
    if (cache_max_age !== undefined) throw Error('Video comments require fresh results. Omit cache_max_age.');
    return { ...video, cursor, trim };
}

function comments(options) {
    return searchHandler({ endpoint, searchTarget: commentTarget, defaultLookup: getComments,
        logParams: ({ trim, cursor }) => ({ trim, paginated: cursor !== '0' }) }, options);
}

module.exports = { comments, commentTarget };
