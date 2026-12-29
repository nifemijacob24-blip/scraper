const { createSearch: standard } = require('./tiktok-search');
const { session, apiKey, keySetting } = require('./getanyapi');

const adapters = {
    ...require('../scrapers/getanyapi-tiktok'),
    ...require('../scrapers/getanyapi-shop'),
    ...require('../scrapers/getanyapi-platforms')
};

// Choose a single paid provider before queueing. Never retry a billed operation
// on a second paid service after a timeout or malformed response.
function createSearch(config, options = {}, previous) {
    const adapter = adapters[config.endpoint];
    const legacy = previous || standard(adapter ? { ...config, timeoutMs: Math.min(10000, config.timeoutMs ?? 9800) } : config, options);
    const env = options.env || process.env;
    if (!adapter || !apiKey(env)) return legacy;
    const { fetchPage, ...shared } = options;
    const lookup = standard({
        ...config, provider: 'GetAnyAPI', keySetting: keySetting(env),
        async request(target, key) {
            const call = session(key);
            const data = await call.run(adapter.sku, adapter.input(target));
            const raw = call.finish(adapter.map(data, target));
            const result = (adapter.convert || config.normalize)(raw, target);
            call.deadline();
            return { ...result, cached: raw.cached };
        },
        normalize: result => result
    }, shared);
    return (target, ...args) => (adapter.eligible && !adapter.eligible(target) ? legacy : lookup)(target, ...args);
}

module.exports = { createSearch };
