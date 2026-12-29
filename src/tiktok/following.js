const { createFollowing, freshCost, endpoint } = require('../services/tiktok-following');
const { followerTarget } = require('./followers');
const { searchHandler } = require('./search');

function following(options) {
    return searchHandler({ endpoint, freshCost, defaultLookup: createFollowing(options),
        searchTarget({ handle, min_time, trim, cache_max_age }) {
            if (handle == null) throw Error('Provide a TikTok handle with up to 24 letters, numbers, underscores or periods.');
            if (cache_max_age !== undefined) throw Error('Omit cache_max_age for TikTok following.');
            return followerTarget({ handle, min_time, trim });
        },
        logParams: ({ trim, min_time }) => ({ trim, paginated: !!min_time }),
        paginationError: 'Use min_time from the previous page or omit it to restart.'
    }, options);
}

module.exports = { following };
