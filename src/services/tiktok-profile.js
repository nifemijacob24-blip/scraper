const { createSearch } = require('./tiktok-search');
const { proxyLookup } = require('./tiktok-proxies');
const { readProfile, normalize } = require('../scrapers/tiktok-profile');
const endpoint = '/v1/tiktok/profile';

function createProfile({ env = process.env, now = Date.now, read = readProfile, ...options } = {}) {
    const publicLookup = proxyLookup({ env, now, read, normalize, eligible: target => !!target.handle });
    return createSearch({ endpoint, normalize, publicLookup, label: 'TikTok profile', timeoutMs: 10000,
        allowCache: true, forwardCacheAge: true,
        formatHit: (data, time) => ({ ...data, cached: true, cached_at: new Date(time).toISOString() }),
        parameters: ({ handle, user_id }) => ({ handle, user_id })
    }, { env, now, ...options });
}

module.exports = { endpoint, createProfile, getProfile: createProfile() };
