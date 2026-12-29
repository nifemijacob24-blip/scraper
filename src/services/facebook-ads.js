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
            env, now, read, run: runBrowser,
            preferred: kind === 'company' ? 'Decodo' : 'Rayobyte',
            eligible: target => kind !== 'company' || !!target.pageId,
            normalize: (html, target) => normalize(kind, parseLibrary(html, kind, target), target)
        }) : undefined;
        return createSearch({ endpoint, parameters, allowCache, publicLookup, platform: 'Facebook',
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
