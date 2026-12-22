const { videoTarget } = require('./video-url');
const { endpoint, getVideo, freshCost } = require('../services/tiktok-video');
const { searchHandler } = require('./search');

function detailsTarget({ url, get_transcript = 'false', region, trim = 'false', download_media = 'false', cache_max_age }) {
    const target = videoTarget(url, true);
    if (![get_transcript, trim, download_media].every(v => ['true', 'false'].includes(v))) {
        throw Error('Set get_transcript, trim and download_media to true or false.');
    }
    if (region !== undefined && (typeof region !== 'string' || !/^[a-z]{2}$/i.test(region))) {
        throw Error('Set region to a two-letter country code such as US or NG.');
    }
    if (cache_max_age !== undefined && !['1d', '3d', '7d', '14d', '30d'].includes(cache_max_age)) {
        throw Error('Invalid cache_max_age.');
    }
    return { ...target, region: region?.toUpperCase(), get_transcript, trim, download_media, cache_max_age };
}

function video(options) {
    return searchHandler({ endpoint, defaultLookup: getVideo, searchTarget: detailsTarget, freshCost,
        logParams: ({ url, id, ...filters }) => filters }, options);
}

module.exports = { video, detailsTarget };
