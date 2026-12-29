const { groupTarget } = require('./group');
const { searchHandler } = require('../tiktok/search');
const { endpoint, getGroupPosts } = require('../services/facebook-group-posts');
const { validCursor } = require('../scrapers/facebook-group-posts');

function postsTarget({ url, group_id, sort_by = 'CHRONOLOGICAL', cursor, cache_max_age }) {
    if (cache_max_age !== undefined) throw Error('Facebook group posts require fresh results. Omit cache_max_age.');
    const group = groupTarget({ url, group_id });
    const sort = typeof sort_by === 'string' && sort_by.trim().toUpperCase();
    if (!['CHRONOLOGICAL', 'TOP_POSTS', 'RECENT_ACTIVITY', 'CHRONOLOGICAL_LISTINGS'].includes(sort)) {
        throw Error('Set sort_by to CHRONOLOGICAL, TOP_POSTS, RECENT_ACTIVITY or CHRONOLOGICAL_LISTINGS.');
    }
    if (cursor !== undefined && !validCursor(cursor)) throw Error('Use the cursor from the previous page, or omit cursor to start over.');
    const target = group_id === undefined && group.group_id ? { url: 'https://www.facebook.com/groups/' + group.group_id } : group;
    return { ...target, sort_by: sort, cursor };
}

function groupPosts(options) {
    return searchHandler({ endpoint, searchTarget: postsTarget, defaultLookup: getGroupPosts,
        logParams: ({ group_id, sort_by, cursor }) => ({ byId: !!group_id, sort_by, paginated: !!cursor }) }, options);
}

module.exports = { postsTarget, groupPosts };
