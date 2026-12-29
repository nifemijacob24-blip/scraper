const { searchHandler } = require('../tiktok/search');
const { postUrl } = require('./post-comments');
const { endpoint, getPost } = require('../services/facebook-post');

function postTarget({ url, cache_max_age }) {
    if (cache_max_age !== undefined && !['1d', '3d', '7d', '14d', '30d'].includes(cache_max_age)) {
        throw Error('Invalid cache_max_age.');
    }
    try { return { url: postUrl(url), cache_max_age }; }
    catch { throw Error('Provide a Facebook post or reel URL in url.'); }
}

function post(options) {
    return searchHandler({ endpoint, searchTarget: postTarget, defaultLookup: getPost,
        logParams: ({ cache_max_age }) => ({ cache_max_age }) }, options);
}

module.exports = { postTarget, post };
