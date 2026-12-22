const { createSearch } = require('./tiktok-search');
const { queues } = require('./instagram-basic-profile');
const { proxyLookup } = require('./tiktok-proxies');
const { normalize, readLive, readLiveHttp } = require('../scrapers/tiktok-live');
const endpoint = '/v1/tiktok/user/live';

function createLive({ env = process.env, read = readLiveHttp, browser = readLive, runBrowser = queues.runBrowser,
    now = Date.now, ...options } = {}) {
    const httpLookup = proxyLookup({ env, now, normalize, read });
    const browserLookup = proxyLookup({ env, now, read: browser, normalize, run: runBrowser });
    async function publicLookup(target, warn) {
        const render = new Set();
        const result = await httpLookup(target, warn, { onShell: proxy => render.add(proxy) });
        if (result || !render.size) return result;
        return browserLookup(target, (name, error) => warn(name + ' browser', error), { allowedProxies: render });
    }
    return createSearch({ endpoint, normalize, publicLookup, label: 'TikTok live', timeoutMs: 10000,
        parameters: ({ handle }) => ({ handle }) }, { env, now, ...options });
}

module.exports = { endpoint, createLive, getLive: createLive() };
