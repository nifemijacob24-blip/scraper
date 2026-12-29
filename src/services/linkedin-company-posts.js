const { createSearch } = require('./tiktok-search');
const { proxyLookup } = require('./tiktok-proxies');
const { readCompany, normalize } = require('../scrapers/linkedin-company-posts');
const endpoint = '/v1/linkedin/company/posts';

function createCompanyPosts({ env = process.env, now = Date.now, read = readCompany, ...options } = {}) {
    // Only Rayobyte verified a complete public first page within the time budget.
    const publicLookup = proxyLookup({ env: { RAYOBYTE_PROXY_URL: env.RAYOBYTE_PROXY_URL },
        now, read, normalize, eligible: q => q.page === '1' && q.url.includes('/company/') });
    return createSearch({ endpoint, normalize, publicLookup, platform: 'LinkedIn',
        label: 'LinkedIn company posts', timeoutMs: 9800, parameters: ({ url, page }) => ({ url, page })
    }, { env, now, ...options });
}

module.exports = { endpoint, createCompanyPosts, getCompanyPosts: createCompanyPosts() };
