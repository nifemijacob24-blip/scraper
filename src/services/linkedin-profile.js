const { createSearch } = require('./tiktok-search');
const { proxyLookup } = require('./tiktok-proxies');
const { readProfile, normalize } = require('../scrapers/linkedin-profile');
const endpoint = '/v1/linkedin/profile';

function createProfile({ env = process.env, now = Date.now, read = readProfile, ...options } = {}) {
    const publicLookup = proxyLookup({ env, now, read, normalize });
    return createSearch({ endpoint, normalize, publicLookup, platform: 'LinkedIn',
        label: 'LinkedIn profile', timeoutMs: 10000, parameters: ({ url }) => ({ url })
    }, { env, now, ...options });
}

module.exports = { endpoint, createProfile, getProfile: createProfile() };
