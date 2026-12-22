const { createSearch } = require('./tiktok-search');
const { proxyLookup } = require('./tiktok-proxies');
const { normalize, readVideo } = require('../scrapers/tiktok-video');
const endpoint = '/v1/tiktok/video';
const freshCost = target => target.download_media === 'true' ? 11 : 1;

function createVideo({ env = process.env, now = Date.now, read = readVideo, ...options } = {}) {
    const publicLookup = proxyLookup({ env, now, read, normalize, eligible: target =>
        target.id && target.url.includes('/video/') && !target.region && target.download_media === 'false' });
    return createSearch({ endpoint, providerPath: '/v2/tiktok/video', normalize, publicLookup, freshCost,
        label: 'TikTok video', timeoutMs: 10000, allowCache: true, forwardCacheAge: true,
        formatHit: (data, time) => ({ ...data, cached: true, cached_at: new Date(time).toISOString() }),
        parameters: ({ url, get_transcript, region, trim, download_media }) =>
            ({ url, get_transcript, region, trim, download_media })
    }, { env, now, ...options });
}

module.exports = { endpoint, createVideo, getVideo: createVideo(), freshCost };
