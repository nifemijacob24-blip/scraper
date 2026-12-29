const { createSearch } = require('./getanyapi-search');
const { normalize } = require('../scrapers/tiktok-followers');
const endpoint = '/v1/tiktok/user/following';
const freshCost = () => 2;

function createFollowing(options) {
    return createSearch({ endpoint, label: 'TikTok following', timeoutMs: 9800, freshCost,
        parameters: ({ handle, min_time, trim }) => ({ handle, min_time, trim }),
        normalize(raw, target) {
            const result = normalize({ ...raw, followers: raw.followings }, target);
            result.data.followings = result.data.followers;
            delete result.data.followers;
            return result;
        }
    }, options);
}

module.exports = { createFollowing, freshCost, endpoint };
