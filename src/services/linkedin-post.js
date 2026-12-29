const { createSearch } = require('./tiktok-search');
const { proxyLookup } = require('./tiktok-proxies');
const { readPost, normalize } = require('../scrapers/linkedin-post');
const endpoint = '/v1/linkedin/post';

function createPost({ env = process.env, now = Date.now, read = readPost, ...options } = {}) {
    const modes = {};
    for (const mode of ['posts', 'pulse', 'feed']) {
        // Feed URLs verified only through Decodo. Keep cooldowns separate by URL type.
        const settings = mode === 'feed' ? { PROXY_URL: env.PROXY_URL } : env;
        const publicLookup = proxyLookup({ env: settings, now, read, normalize });
        modes[mode] = createSearch({ endpoint, normalize, publicLookup, platform: 'LinkedIn',
            label: 'LinkedIn post', timeoutMs: 9800, parameters: ({ url }) => ({ url })
        }, { env, now, ...options });
    }
    return (target, ...args) => modes[new URL(target.url).pathname.split('/')[1]](target, ...args);
}

module.exports = { endpoint, createPost, getPost: createPost() };
