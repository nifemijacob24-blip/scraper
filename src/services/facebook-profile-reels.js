const { createSearch } = require('./tiktok-search');
const { proxyLookup } = require('./tiktok-proxies');
const { readReels, normalize } = require('../scrapers/facebook-profile-reels');
const endpoint = '/v1/facebook/profile/reels';

function createProfileReels({ env = process.env, now = Date.now, read = readReels, ...options } = {}) {
    const modes = new Map();
    return (target, ...args) => {
        const mode = target.cursor ? 'cursor' : 'first';
        if (!modes.has(mode)) {
            // Only the initial collection is embedded in the public document.
            const publicLookup = mode === 'cursor' ? undefined :
                proxyLookup({ env, now, read, normalize });
            modes.set(mode, createSearch({ endpoint, publicLookup, normalize, platform: 'Facebook',
                label: 'Facebook profile reels', timeoutMs: 9800,
                parameters: ({ url, next_page_id, cursor }) => ({ url, next_page_id, cursor })
            }, { env, now, ...options }));
        }
        return modes.get(mode)(target, ...args);
    };
}

module.exports = { endpoint, createProfileReels, getProfileReels: createProfileReels() };
