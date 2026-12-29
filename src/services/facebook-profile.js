const { createSearch } = require('./getanyapi-search');
const { proxyLookup } = require('./tiktok-proxies');
const profile = require('../scrapers/facebook-profile');
const posts = require('../scrapers/facebook-profile-posts');
const events = require('../scrapers/facebook-profile-events');
const transcript = require('../scrapers/facebook-post-transcript');

const routes = {
    profile: { endpoint: '/v1/facebook/profile', read: profile.readProfile, normalize: profile.normalize },
    profilePosts: { endpoint: '/v1/facebook/profile/posts', read: posts.readPosts, normalize: posts.normalize,
        parameters: ({ url, pageId, cursor }) => ({ url, pageId, cursor }),
        mode: q => q.cursor ? 'cursor' : q.pageId ? 'numeric' : 'public' },
    // The managed cursor differs from the public collection cursor and cannot be interchanged.
    profileEvents: { endpoint: '/v1/facebook/profile/events', normalize: events.normalize,
        parameters: ({ url, cursor }) => ({ url, cursor }), mode: q => q.cursor ? 'cursor' : 'managed' },
    postTranscript: { endpoint: '/v1/facebook/post/transcript', read: transcript.readTranscript,
        normalize: transcript.normalize, allowCache: true, mode: q => q.videoId ? 'public' : 'managed' }
};

function createLookup(name, { env = process.env, now = Date.now, read, ...options } = {}) {
    const config = routes[name];
    const { endpoint, normalize, allowCache = false, parameters = ({ url }) => ({ url }) } = config;
    const modes = new Map();
    return (target, ...args) => {
        const mode = config.mode?.(target) || 'public';
        if (!modes.has(mode)) {
            const publicLookup = mode === 'public' || mode === 'numeric' ?
                proxyLookup({ env, now, read: read || config.read, normalize }) : undefined;
            modes.set(mode, createSearch({ endpoint, normalize, publicLookup, parameters, platform: 'Facebook',
                label: 'Facebook ' + endpoint.split('/').slice(3).join(' '), timeoutMs: 9800,
                allowCache, forwardCacheAge: allowCache,
                formatHit: (data, time) => ({ ...data, cached: true, cached_at: new Date(time).toISOString() })
            }, { env, now, ...options }));
        }
        return modes.get(mode)(target, ...args);
    };
}

module.exports = { routes, createLookup };
