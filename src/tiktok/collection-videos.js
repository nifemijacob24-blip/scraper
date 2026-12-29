const { searchHandler } = require('./search');
const { validCursor } = require('../scrapers/tiktok-collection-videos');
const { endpoint, getCollectionVideos } = require('../services/tiktok-collection-videos');
const paginationError = 'Set cursor to max_cursor from the previous page or omit it to start over.';

function collectionTarget({ url, cursor, cache_max_age }) {
    const invalid = 'Provide a public TikTok collection URL in url, such as https://www.tiktok.com/@handle/collection/name-123456789.';
    if (typeof url !== 'string' || url.length > 4096 || !/^https:\/\/(?:www\.)?tiktok\.com\//i.test(url)) throw Error(invalid);
    const page = new URL(url);
    const match = /^\/@[\w.]{1,24}\/collection\/(?:[^/]+-)?([1-9]\d{0,19})\/?$/.exec(page.pathname);
    if (!match || /%2f|%5c/i.test(page.pathname)) throw Error(invalid);
    if (cursor !== undefined && !validCursor(cursor)) throw Error(paginationError);
    if (cache_max_age !== undefined) throw Error('Collection videos require fresh results. Omit cache_max_age.');
    return { url: 'https://www.tiktok.com' + page.pathname.replace(/\/$/, ''), collection_id: match[1], cursor };
}

function collectionVideos(options) {
    return searchHandler({ endpoint, searchTarget: collectionTarget, defaultLookup: getCollectionVideos,
        logParams: ({ cursor }) => ({ paginated: !!cursor }), paginationError }, options);
}

module.exports = { collectionVideos, collectionTarget };
