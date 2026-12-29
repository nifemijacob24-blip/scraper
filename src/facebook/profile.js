const { searchHandler } = require('../tiktok/search');
const { routes, createLookup } = require('../services/facebook-profile');
const { validCursor } = require('../scrapers/facebook-group-posts');
const { id } = require('../scrapers/facebook-public');
const { postTarget } = require('./post');

function profileTarget({ handle, url, pageId, cursor, cache_max_age }, name) {
    if (cache_max_age !== undefined) throw Error('Omit cache_max_age for this Facebook endpoint.');
    const feed = name === 'profilePosts' || name === 'profileEvents';
    if (cursor !== undefined && (!feed || !validCursor(cursor))) {
        throw Error('Use the cursor from the previous page, or omit cursor to start over.');
    }
    if (name === 'profilePosts' && pageId !== undefined) {
        if (typeof pageId !== 'string' || !id(pageId.trim())) throw Error('Provide a numeric Facebook pageId.');
        return { pageId: pageId.trim(), cursor };
    }
    const input = handle || url;
    const match = typeof input === 'string' && input.trim().match(
        /^(?:(?:https?:\/\/)?(?:(?:www|m|web)\.)?facebook\.com\/)?@?([a-z0-9][a-z0-9._-]{0,99})(?:\/(events|posts))?\/?(?:[?#].*)?$/i);
    const tab = match?.[2]?.toLowerCase();
    if (!match || /^(groups|reel|reels|photo|photos|watch|events|login|marketplace|share|pages|videos|posts|.*\.php)$/i.test(match[1]) ||
        (tab && routes[name].endpoint.split('/').pop() !== tab)) {
        throw Error('Provide a Facebook profile URL in url or a page handle in handle.');
    }
    const target = { url: 'https://www.facebook.com/' + match[1] };
    if (feed) target.cursor = cursor;
    return target;
}

function transcriptTarget(query) {
    const target = postTarget(query);
    const link = new URL(target.url);
    const videoId = link.pathname.match(/^\/(?:reel|(?:[\w.-]+\/)?videos)\/(\d+)$/)?.[1] ?? link.searchParams.get('v');
    if ((videoId != null && !id(videoId)) || (!videoId && /\/(?:reel|videos)\//.test(link.pathname)) ||
        /\/(?:photo(?:\.php)?|photos)(?:\/|$)/.test(link.pathname)) {
        throw Error('Provide a Facebook post or reel URL in url.');
    }
    return { ...target, videoId };
}

function handler(name, options) {
    const searchTarget = name === 'postTranscript' ? transcriptTarget : query => profileTarget(query, name);
    return searchHandler({ endpoint: routes[name].endpoint, searchTarget, defaultLookup: createLookup(name),
        logParams: ({ pageId, cursor, cache_max_age }) => ({ byId: !!pageId, paginated: !!cursor, cache_max_age })
    }, options);
}

module.exports = { handler, profileTarget, transcriptTarget };
