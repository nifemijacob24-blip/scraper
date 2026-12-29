const { createSearch } = require('./getanyapi-search');
const { proxyLookup } = require('./tiktok-proxies');
const { readTimeline, normalize } = require('../scrapers/twitter');

const routes = {
    transcript: { endpoint: '/v1/twitter/tweet/transcript', cache: true },
    community: { endpoint: '/v1/twitter/community', community: true },
    communityTweets: { endpoint: '/v1/twitter/community/tweets', community: true },
    tweet: { endpoint: '/v1/twitter/tweet', cache: true, trim: true, timeline: true },
    profileTweets: { endpoint: '/v1/twitter/profile/tweets', providerPath: '/v1/twitter/user-tweets',
        handle: true, trim: true, timeline: true },
    profile: { endpoint: '/v1/twitter/profile', handle: true, cache: true, timeline: true }
};

function createTwitterLookup(name, { env = process.env, now = Date.now, read = readTimeline, ...options } = {}) {
    const config = routes[name];
    const convert = (raw, target, direct) => normalize(name, raw, target, direct);
    const publicLookup = config.timeline ? proxyLookup({ env, now, read, normalize: convert,
        eligible: target => !!(target.handle || target.author) }) : undefined;
    return createSearch({ endpoint: config.endpoint, providerPath: config.providerPath,
        platform: 'Twitter', label: 'Twitter ' + config.endpoint.split('/').slice(3).join(' '),
        timeoutMs: 9800, allowCache: !!config.cache, forwardCacheAge: !!config.cache,
        publicLookup, normalize: convert,
        parameters: ({ handle, url, trim }) => ({
            ...(config.handle ? { handle } : { url }), ...(trim === undefined ? {} : { trim })
        }),
        formatHit: (data, time) => ({ ...data, cached: true, cached_at: new Date(time).toISOString() })
    }, { env, now, ...options });
}

module.exports = { routes, createTwitterLookup };
