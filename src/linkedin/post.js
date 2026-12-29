const { searchHandler } = require('../tiktok/search');
const { endpoint, getPost } = require('../services/linkedin-post');
const { postUrl } = require('../scrapers/linkedin-post');

function postTarget({ url, cache_max_age }) {
    const canonical = postUrl(url);
    if (!canonical) throw Error('Provide a LinkedIn post or article URL in url using /posts/, /feed/update/ or /pulse/.');
    if (cache_max_age !== undefined) throw Error('LinkedIn posts require fresh results. Omit cache_max_age.');
    return { url: canonical };
}

function post(options) {
    return searchHandler({ endpoint, searchTarget: postTarget, defaultLookup: getPost,
        logParams: () => ({}) }, options);
}

module.exports = { post, postTarget };
