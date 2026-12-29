const { createSearch } = require('./tiktok-search');
const { proxyLookup } = require('./tiktok-proxies');
const { readComments, normalize } = require('../scrapers/facebook-post-comments');
const endpoint = '/v1/facebook/post/comments';

function createComments({ env = process.env, now = Date.now, read = readComments, ...options } = {}) {
    const modes = new Map();
    return (target, ...args) => {
        const path = target.url && new URL(target.url).pathname;
        const direct = !target.cursor && path && /^\/(?:groups\/[\w.-]+\/(?:posts|permalink)|[\w.-]+\/posts)\//.test(path);
        const mode = direct ? target.sort : target.cursor ? 'cursor' : 'managed';
        if (!modes.has(mode)) {
            const publicLookup = direct ? proxyLookup({ env, now, read, normalize }) : undefined;
            modes.set(mode, createSearch({ endpoint, publicLookup, normalize, platform: 'Facebook',
                label: 'Facebook post comments', timeoutMs: 9800,
                parameters: ({ url, feedback_id, sort, cursor }) => ({ url, feedback_id, sort, cursor })
            }, { env, now, ...options }));
        }
        return modes.get(mode)(target, ...args);
    };
}

module.exports = { endpoint, createComments, getComments: createComments() };
