const { searchHandler } = require('../tiktok/search');
const { endpoint, getGroup } = require('../services/facebook-group');
const { groupKey } = require('../scrapers/facebook-group');

function groupTarget({ url, group_id, cache_max_age }) {
    if (cache_max_age !== undefined) throw Error('Facebook group details require fresh results. Omit cache_max_age.');
    if (group_id !== undefined) {
        if (typeof group_id !== 'string' || !/^[1-9]\d{0,19}$/.test(group_id.trim())) {
            throw Error('Set group_id to a positive numeric Facebook group ID.');
        }
        return { group_id: group_id.trim() };
    }
    const key = groupKey(url);
    if (!key) throw Error('Provide a Facebook group URL in url or a numeric group_id.');
    return /^\d+$/.test(key) ? { group_id: key } : { url: 'https://www.facebook.com/groups/' + key };
}

function group(options) {
    return searchHandler({ endpoint, searchTarget: groupTarget, defaultLookup: getGroup,
        logParams: ({ group_id }) => ({ byId: !!group_id }) }, options);
}

module.exports = { groupTarget, group };
