const { createSearch } = require('./tiktok-search');
const { proxyLookup } = require('./tiktok-proxies');
const { readGroup, normalize } = require('../scrapers/facebook-group');
const endpoint = '/v1/facebook/group';

function createGroup({ env = process.env, now = Date.now, read = readGroup, ...options } = {}) {
    const publicLookup = proxyLookup({ env, now, read, normalize });
    return createSearch({ endpoint, normalize, publicLookup, platform: 'Facebook',
        label: 'Facebook group', timeoutMs: 9800, parameters: ({ url, group_id }) => group_id ? { group_id } : { url }
    }, { env, now, ...options });
}

module.exports = { endpoint, createGroup, getGroup: createGroup() };
