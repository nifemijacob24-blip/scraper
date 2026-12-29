const { createSearch } = require('./tiktok-search');
const { proxyLookup } = require('./tiktok-proxies');
const { readCompany, normalize } = require('../scrapers/linkedin-company');
const endpoint = '/v1/linkedin/company';

function createCompany({ env = process.env, now = Date.now, read = readCompany, ...options } = {}) {
    const publicLookup = proxyLookup({ env, now, read, normalize });
    return createSearch({ endpoint, normalize, publicLookup, platform: 'LinkedIn',
        label: 'LinkedIn company', timeoutMs: 10000, parameters: ({ url }) => ({ url })
    }, { env, now, ...options });
}

module.exports = { endpoint, createCompany, getCompany: createCompany() };
