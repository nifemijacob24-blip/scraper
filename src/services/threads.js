const axios = require('axios');
const { queues } = require('./instagram-basic-profile');
const { proxyLookup } = require('./tiktok-proxies');
const { createSearch } = require('./tiktok-search');
const { read } = require('../scrapers/threads-public');
const { normalize } = require('../scrapers/threads');

const endpoints = {
    profile: '/v1/threads/profile', posts: '/v1/threads/user/posts', search: '/v1/threads/search',
    post: '/v1/threads/post', users: '/v1/threads/search/users'
};

const threadsPrice = kind => kind === 'users' ? 2 : 1;

function parameters({ handle, query, url, trim, start_date, end_date }) {
    return { handle, query, url, trim, start_date, end_date };
}

async function managed(kind, target, key) {
    const { handle, query, url, trim, cache_max_age } = target;
    const params = Object.fromEntries(Object.entries({ handle, query, url, trim, cache_max_age }).filter(([, v]) => v !== undefined));
    const { data } = await axios.get('https://api.scrapecreators.com' + endpoints[kind], {
        params, headers: { 'x-api-key': key, Accept: 'application/json' }, proxy: false,
        signal: AbortSignal.timeout(9600), maxRedirects: 0, maxContentLength: 6 * 1024 * 1024
    });
    return data;
}

function createThreadsLookup(kind, { env = process.env, now = Date.now, read: reader = read,
    runBrowser = queues.runBrowser, fetchPage = managed, ...options } = {}) {
    const publicLookup = proxyLookup({
        env, now, run: runBrowser, read: (target, proxy) => reader(kind, target, proxy),
        normalize: (raw, target) => normalize(kind, raw, target, true)
    });
    return createSearch({
        endpoint: endpoints[kind], label: 'Threads ' + kind, platform: 'Threads',
        freshCost: () => threadsPrice(kind),
        allowCache: kind === 'profile' || kind === 'post', publicLookup, parameters,
        formatHit: (data, time) => ({ ...data, cached: true, cached_at: new Date(time).toISOString() }),
        async request(target, key) {
            const start = performance.now();
            const result = normalize(kind, await fetchPage(kind, target, key), target);
            if (performance.now() - start > 10000) throw Object.assign(Error('Timeout'), { statusCode: 504 });
            return result;
        },
        normalize: result => result
    }, { env, now, ...options });
}

module.exports = { createThreadsLookup, endpoints, threadsPrice };
