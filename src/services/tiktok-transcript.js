const { createSearch } = require('./tiktok-search');
const { proxyLookup } = require('./tiktok-proxies');
const { normalize, readTranscript } = require('../scrapers/tiktok-transcript');
const endpoint = '/v1/tiktok/video/transcript';

function createTranscript({ env = process.env, now = Date.now, read = readTranscript, ...options } = {}) {
    const publicLookup = proxyLookup({ env, now, read, normalize, eligible: target => !!target.id });
    return createSearch({ endpoint, normalize, publicLookup, label: 'TikTok transcript', timeoutMs: 10000,
        parameters: ({ url, language, use_ai_as_fallback }) => ({ url, language, use_ai_as_fallback })
    }, { env, now, ...options });
}

module.exports = { endpoint, createTranscript, getTranscript: createTranscript() };
