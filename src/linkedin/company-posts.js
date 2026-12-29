const { companyTarget } = require('./company');
const { searchHandler } = require('../tiktok/search');
const { endpoint, getCompanyPosts } = require('../services/linkedin-company-posts');

function postsTarget({ url, handle, page = '1', cache_max_age }) {
    if (typeof page !== 'string' || !/^[1-7]$/.test(page)) throw Error('Set page to a whole number from 1 to 7.');
    if (cache_max_age !== undefined) throw Error('LinkedIn company posts require fresh results. Omit cache_max_age.');
    // School URLs are also supported by the managed posts endpoint.
    const school = typeof url === 'string' &&
        /^https?:\/\/(?:(?:www|[a-z]{2})\.)?linkedin\.com\/school\//i.test(url.trim());
    const target = companyTarget({ url: school ? url.replace(/\/school\//i, '/company/') : url, handle });
    return { url: school ? target.url.replace('/company/', '/school/') : target.url, page };
}

function companyPosts(options) {
    return searchHandler({ endpoint, searchTarget: postsTarget, defaultLookup: getCompanyPosts,
        logParams: ({ page }) => ({ page: Number(page) }) }, options);
}

module.exports = { companyPosts, postsTarget };
