const { endpoint, getLive } = require('../services/tiktok-live');
const { validHandle } = require('../scrapers/tiktok-live');
const { searchHandler } = require('./search');

function liveTarget({ handle, cache_max_age }) {
    const name = typeof handle === 'string' && handle.trim().replace(/^@/, '').toLowerCase();
    if (!validHandle(name)) throw Error('Provide a TikTok handle with up to 24 letters, numbers, underscores or periods.');
    if (cache_max_age !== undefined) throw Error('Live status requires fresh results. Omit cache_max_age.');
    return { handle: name };
}

function live(options) {
    return searchHandler({ endpoint, searchTarget: liveTarget, defaultLookup: getLive,
        logParams: ({ handle }) => ({ handleLength: handle.length }) }, options);
}

module.exports = { live, liveTarget };
