const { searchHandler } = require('../tiktok/search');
const { endpoint, getCompany } = require('../services/linkedin-company');

function companyTarget({ url, handle, cache_max_age }) {
    const input = url || handle;
    let value = typeof input === 'string' ? input.trim() : '';
    try { value = decodeURI(value); } catch { value = ''; }
    const match = /^(?:https?:\/\/(?:(?:www|[a-z]{2})\.)?linkedin\.com\/company\/|@?(?:company\/)?)([\p{L}\p{M}\d_-]{1,100})\/?(?:[?#].*)?$/iu.exec(value);
    if (!match) throw Error('Provide a LinkedIn company URL or handle, such as https://www.linkedin.com/company/example.');
    if (cache_max_age !== undefined) throw Error('LinkedIn companies require fresh results. Omit cache_max_age.');
    return { url: 'https://www.linkedin.com/company/' + encodeURIComponent(match[1].toLowerCase()) };
}

function company(options) {
    return searchHandler({ endpoint, searchTarget: companyTarget, defaultLookup: getCompany,
        logParams: () => ({}) }, options);
}

module.exports = { companyTarget, company };
