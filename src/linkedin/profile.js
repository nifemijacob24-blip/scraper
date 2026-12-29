const { searchHandler } = require('../tiktok/search');
const { endpoint, getProfile } = require('../services/linkedin-profile');

function profileTarget({ url, handle, cache_max_age }) {
    const input = url || handle;
    let value = typeof input === 'string' ? input.trim() : '';
    try { value = decodeURI(value); } catch { value = ''; }
    const match = /^(?:https?:\/\/(?:(?:www|[a-z]{2})\.)?linkedin\.com\/in\/|@?(?:in\/)?)([\p{L}\p{M}\d_-]{1,100})\/?(?:[?#].*)?$/iu.exec(value);
    if (!match) throw Error('Provide a LinkedIn profile url or handle, such as https://www.linkedin.com/in/example.');
    if (cache_max_age !== undefined) throw Error('LinkedIn profiles require fresh results. Omit cache_max_age.');
    return { url: 'https://www.linkedin.com/in/' + encodeURIComponent(match[1].toLowerCase()) };
}

function profile(options) {
    return searchHandler({ endpoint, searchTarget: profileTarget, defaultLookup: getProfile,
        logParams: () => ({}) }, options);
}

module.exports = { profileTarget, profile };
