const { searchHandler } = require('../tiktok/search');
const { endpoint, getProfilePhotos } = require('../services/facebook-profile-photos');
const { validCursor } = require('../scrapers/facebook-group-posts');

function photosTarget({ url, handle, cursor, next_page_id, cache_max_age }) {
    if (cache_max_age !== undefined) throw Error('Facebook profile photos require fresh results. Omit cache_max_age.');
    const input = handle || url;
    const match = typeof input === 'string' && input.trim().match(
        /^(?:(?:https?:\/\/)?(?:(?:www|m|web)\.)?facebook\.com\/)?@?([a-z0-9][a-z0-9._-]{0,99})(?:\/photos)?\/?(?:[?#].*)?$/i);
    if (!match || /^(groups|reel|reels|photo|photos|photo\.php|watch|login|profile\.php|marketplace|share|pages|videos|posts)$/i.test(match[1])) {
        throw Error('Provide a Facebook profile URL in url or a page handle in handle.');
    }
    if ((cursor !== undefined || next_page_id !== undefined) && (!validCursor(cursor) || !validCursor(next_page_id))) {
        throw Error('Send both cursor and next_page_id from the previous page or omit both to restart.');
    }
    return { url: 'https://www.facebook.com/' + match[1], cursor, next_page_id };
}

function profilePhotos(options) {
    return searchHandler({ endpoint, searchTarget: photosTarget, defaultLookup: getProfilePhotos,
        logParams: ({ cursor }) => ({ paginated: !!cursor }) }, options);
}

module.exports = { profilePhotos, photosTarget };
