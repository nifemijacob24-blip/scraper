const { createSearch } = require('./tiktok-search');
const { proxyLookup } = require('./tiktok-proxies');
const { readPhotos, normalize } = require('../scrapers/facebook-profile-photos');
const endpoint = '/v1/facebook/profile/photos';

function createProfilePhotos({ env = process.env, now = Date.now, read = readPhotos, ...options } = {}) {
    const modes = new Map();
    return (target, ...args) => {
        const mode = target.cursor ? 'cursor' : 'first';
        if (!modes.has(mode)) {
            // The public photos tab repeats page one when given a cursor.
            const publicLookup = mode === 'cursor' ? undefined :
                proxyLookup({ env, now, read, normalize });
            modes.set(mode, createSearch({ endpoint, publicLookup, normalize, platform: 'Facebook',
                label: 'Facebook profile photos', timeoutMs: 9800,
                parameters: ({ url, next_page_id, cursor }) => ({ url, next_page_id, cursor })
            }, { env, now, ...options }));
        }
        return modes.get(mode)(target, ...args);
    };
}

module.exports = { endpoint, createProfilePhotos, getProfilePhotos: createProfilePhotos() };
