const { createSearch } = require('./tiktok-search');
const { proxyLookup } = require('./tiktok-proxies');
const { readPosts, normalize } = require('../scrapers/facebook-group-posts');
const endpoint = '/v1/facebook/group/posts';

function createGroupPosts({ env = process.env, now = Date.now, read = readPosts, ...options } = {}) {
    const modes = new Map();
    return (target, ...args) => {
        const mode = target.cursor ? 'cursor' : target.sort_by;
        if (!modes.has(mode)) {
            // The public HTML route ignores cursors and repeats the first page.
            const publicLookup = mode === 'cursor' || mode === 'CHRONOLOGICAL_LISTINGS' ? undefined :
                proxyLookup({ env, now, read, normalize });
            modes.set(mode, createSearch({ endpoint, publicLookup, normalize, platform: 'Facebook',
                label: 'Facebook group posts', timeoutMs: 9800,
                parameters: ({ url, group_id, sort_by, cursor }) => ({ url, group_id, sort_by, cursor })
            }, { env, now, ...options }));
        }
        return modes.get(mode)(target, ...args);
    };
}

module.exports = { endpoint, createGroupPosts, getGroupPosts: createGroupPosts() };
