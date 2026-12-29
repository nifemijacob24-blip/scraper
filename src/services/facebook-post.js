const { createSearch } = require('./tiktok-search');
const { proxyLookup } = require('./tiktok-proxies');
const { readPost, normalize } = require('../scrapers/facebook-post');
const endpoint = '/v1/facebook/post';

function createPost({ env = process.env, now = Date.now, read = readPost, ...options } = {}) {
    const modes = new Map();
    return (target, ...args) => {
        const path = new URL(target.url).pathname;
        const mode = /^\/reel\/\d+$/.test(path) ? 'reel' :
            /^\/(?:groups\/[\w.-]+\/(?:posts|permalink)|[\w.-]+\/posts)\//.test(path) ? 'post' : 'managed';
        if (!modes.has(mode)) {
            const publicLookup = mode === 'managed' ? undefined : proxyLookup({ env, now, read, normalize });
            modes.set(mode, createSearch({ endpoint, normalize, publicLookup, platform: 'Facebook',
                label: 'Facebook post', timeoutMs: 9800, allowCache: true, forwardCacheAge: true,
                formatHit: (data, time) => ({ ...data, cached: true, cached_at: new Date(time).toISOString() }),
                parameters: ({ url }) => ({ url })
            }, { env, now, ...options }));
        }
        return modes.get(mode)(target, ...args);
    };
}

module.exports = { endpoint, createPost, getPost: createPost() };
