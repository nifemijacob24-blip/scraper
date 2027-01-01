const axios = require('axios');
const { createSearch } = require('./getanyapi-search');
const { normalize } = require('../scrapers/facebook-ads');
const { readLibrary, parseLibrary } = require('../scrapers/facebook-ad-library');
const { proxyLookup } = require('./tiktok-proxies');
const { queues } = require('./instagram-basic-profile');

const base = '/v1/facebook/adLibrary/';
const endpoints = { ad: base + 'ad', transcript: base + 'ad/transcript',
    search: base + 'search/ads', company: base + 'company/ads' };

function parameters({ method, cache_max_age, ...params }) {
    return params;
}

// Only fixed descriptions are sent to Discord. Browser errors can contain URLs and credentials.
function companyWarning(error, status, elapsed) {
    const message = String(error.message || '');
    let reason = 'Browser retrieval failed';
    if (status === 504) reason = 'Attempt timed out';
    else if (/browserType\.launch|Executable doesn't exist/.test(message)) reason = 'Browser launch failed';
    else if (/net::ERR_|page\.goto/.test(message)) reason = 'Navigation or network failure';
    else if (message === 'Unexpected library filters') reason = 'Requested page or filters did not match';
    else if (message === 'Incomplete public ads') reason = 'Missing or incomplete ads connection';
    else if (message === 'Incomplete ad group') reason = 'Incomplete or restricted ad group';
    else if (message === 'Invalid ad response') reason = 'Ad data failed validation';
    else if (message === 'Oversized library page') reason = 'Document exceeded size limit';
    else if (message === 'Ad page unavailable') reason = 'Unexpected document or redirect';
    else if (message === 'Unavailable page' || message === 'Library challenge') reason = 'Access check or login page';
    else if (message === 'Library response errors') reason = 'Library returned errors';
    else if (message === 'Unverified empty ads') reason = 'Empty page missing confirmation';
    const timing = Number.isSafeInteger(elapsed) ? ' after ' + elapsed + ' ms' : '';
    return reason + timing + '. Fallback may still succeed. Check the request log for the final status.';
}

function createAdsLookup(kind, { env = process.env, now = Date.now, read = readLibrary,
    runBrowser = queues.runBrowser, fetchPage, ...options } = {}) {
    const endpoint = endpoints[kind];
    const allowCache = kind === 'ad' || kind === 'transcript';
    async function managed(target, key) {
        const params = parameters(target);
        if (allowCache && target.cache_max_age) params.cache_max_age = target.cache_max_age;
        const post = !allowCache && target.method === 'POST';
        const response = await axios({
            url: 'https://api.scrapecreators.com' + endpoint,
            method: post ? 'POST' : 'GET', ...(post ? { data: params } : { params }),
            headers: { 'x-api-key': key, Accept: 'application/json' },
            maxRedirects: 0, maxContentLength: 6 * 1024 * 1024, signal: AbortSignal.timeout(9800)
        });
        return response.data;
    }
    function mode(useBrowser) {
        const publicLookup = useBrowser ? proxyLookup({
            env, now, read, run: task => runBrowser(task, { wait: false }),
            preferred: kind === 'company' ? 'Decodo' : 'Rayobyte',
            eligible: target => kind !== 'company' || !!target.pageId,
            normalize: (html, target) => normalize(kind, parseLibrary(html, kind, target), target)
        }) : undefined;
        return createSearch({ endpoint, parameters, allowCache, publicLookup, platform: 'Facebook',
            managedOnBrowserBusy: useBrowser,
            proxyWarning: kind === 'company' ? companyWarning : undefined,
            label: 'Facebook Ad Library', normalize: result => result,
            async request(target, key) {
                const start = performance.now();
                const result = normalize(kind, await (fetchPage || managed)(target, key), target);
                if (performance.now() - start > 10000) throw Object.assign(Error('Timeout'), { statusCode: 504 });
                return result;
            }
        }, { ...options, env, now });
    }
    // Public URLs ignore cursors. Video creatives on the library page contain
    // no spoken transcript. Neither mode should open a browser.
    const first = mode(kind !== 'transcript'), next = allowCache ? null : mode(false);
    return (target, ...args) => (next && target.cursor ? next : first)(target, ...args);
}

module.exports = { endpoints, createAdsLookup };
