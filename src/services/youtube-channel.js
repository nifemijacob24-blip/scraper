const { createResultCache } = require('./result-cache');
const axios = require('axios');
const { queues, backupSettings, createProxyRoutes } = require('./instagram-basic-profile');
const { ProfileBusyError } = require('./instagram-capacity');
const { resultCost } = require('./instagram-profile-credits');
const { expired } = require('./youtube-cursor');
const { notifyChannelFailure } = require('../utils/notifier');
const { readChannelPage, normalizeChannel } = require('../scrapers/youtube');

const DAY = 86400000;

// Match the public page's en-US locale on Rayobyte's rotating gateway.
// Keep explicit targeting, custom gateways and other endpoints unchanged.
function channelProxy(provider, feed) {
    if (!URL.canParse(provider.proxy)) return provider.proxy;
    const url = new URL(provider.proxy);
    // Public Posts, Shorts and watch pages use the US gateway. Use Decodo's
    // documented backconnect format only for plain residential logins.
    if ((feed?.posts || feed?.shorts || feed?.transcript || feed?.comments || feed?.video) && provider.name === 'Decodo' && url.hostname === 'gate.decodo.com' &&
        url.username && url.password && Number(url.port) > 10000 && Number(url.port) <= 49999 &&
        !/^(?:user-)|-(?:country|region|state|city|session|asn|zip)-/i.test(url.username)) {
        url.port = '7000';
        url.username = 'user-' + url.username + '-country-us';
        return url.href;
    }
    if (provider.name !== 'Rayobyte') return provider.proxy;
    if (!url.hostname.endsWith('.gw.rayobyte.com') || !url.password ||
        /-(?:country|region|city|session|asn|zip)-/i.test(decodeURIComponent(url.password))) return provider.proxy;
    url.password += '-country-US';
    return url.href;
}

async function managedChannel(target, age, key) {
    const params = { [target.kind]: target.value };
    if (age) params.cache_max_age = age;
    const { data } = await axios.get('https://api.scrapecreators.com/v1/youtube/channel', {
        params, headers: { 'x-api-key': key, Accept: 'application/json' },
        maxRedirects: 0, maxContentLength: 512 * 1024, signal: AbortSignal.timeout(15000)
    });
    return data;
}

function statusOf(error) {
    if (error.name === 'TimeoutError' || ['ERR_CANCELED', 'ETIMEDOUT', 'ECONNABORTED'].includes(error.code)) return 504;
    const status = error.response?.status ?? error.statusCode;
    return [404, 429, 504].includes(status) ? status : 502;
}

function createChannelLookup({ env = process.env, read = readChannelPage, fallback = managedChannel,
    run = queues.runLookup, notify = notifyChannelFailure, now = Date.now, feed } = {}) {
    const { backup, backupName } = backupSettings(env);
    const providers = createProxyRoutes(env.PROXY_URL?.trim(), backup, backupName, feed?.video ? 'Rayobyte' : undefined)
        .filter(route => route.proxy);
    const videos = !!feed?.videos;
    const anyApi = videos || feed?.search;
    const apiKey = anyApi ? env.GETANYAPI_KEY : env.SCRAPE_CREATORS_API_KEY;
    if (apiKey) providers.push({ name: anyApi ? 'GetAnyAPI' : 'ScrapeCreators' });
    const health = new Map();
    const cache = createResultCache(128, 128 * 1024);
    const pending = new Map();

    function alert(stage, statusCode, method) {
        Promise.resolve().then(() => notify({ stage, statusCode, method, videos,
            playlists: !!feed?.playlists, lives: !!feed?.lives, posts: !!feed?.posts, shorts: !!feed?.shorts,
            comments: !!feed?.comments, search: !!feed?.search, transcript: !!feed?.transcript, video: !!feed?.video })).catch(() => {});
    }

    async function extract(target, age, method) {
        let statusCode = 502;
        for (const provider of providers) {
            if (!provider.proxy && feed?.canFallback && !feed.canFallback(target)) continue;
            if (target.cursor && target.cursor.managed !== !provider.proxy) continue;
            const key = provider.name + '/' + target.kind + (target.cursor ? '/page' : '');
            const state = health.get(key) || { failures: 0, resumeAt: 0 };
            health.set(key, state);
            if (now() < state.resumeAt) continue;
            try {
                let data, cachedAt = null, cost = 1;
                if (provider.proxy) {
                    const raw = await read(target, channelProxy(provider, feed));
                    data = feed ? feed.normalize(raw, target, false) : normalizeChannel(raw, target);
                } else {
                    const raw = await fallback(target, age, apiKey);
                    if (!feed && (raw?.success !== true || raw.error)) throw Error('Channel provider unavailable');
                    data = feed ? feed.normalize(raw, target, true) : normalizeChannel(raw, target);
                    cost = resultCost(raw);
                    if (!cost && typeof raw.cached_at === 'string') {
                        const time = Date.parse(raw.cached_at);
                        if (Number.isFinite(time)) {
                            if (time > now() || (age && now() - time > parseInt(age, 10) * DAY)) throw Error('Invalid cache age');
                            cachedAt = new Date(time).toISOString();
                        }
                    }
                }
                state.failures = state.resumeAt = 0;
                return { data, cost, cachedAt };
            } catch (error) {
                if (error instanceof ProfileBusyError) throw error;
                if (feed?.comments && error.commentsDisabled) {
                    state.failures = 0;
                    throw error;
                }
                if (feed && error.statusCode === 400) throw error;
                statusCode = statusOf(error);
                if (statusCode === 404) {
                    state.failures = 0;
                    break;
                }
                const upstream = error.response?.status;
                alert(provider.name, Number.isInteger(upstream) && upstream >= 400 && upstream <= 599 ? upstream : statusCode, method);
                if (++state.failures >= 3) {
                    state.failures = 0;
                    state.resumeAt = now() + 300000;
                }
            }
        }
        throw Object.assign(Error('Channel unavailable'), { statusCode });
    }

    async function load(target, age, key, user, charge, method) {
        const { data, cost, cachedAt } = await extract(target, age, method);
        const time = now();
        const remaining = cost ? await charge(user, cost) : user.credits;
        // Only a validated and paid fresh lookup can seed a local entry.
        if (age && cost) {
            cache.set(key, { data, time });
        }
        return { ...data, cached: !cost, cached_at: cachedAt, credits_charged: cost, credits_remaining: remaining };
    }

    return async function lookup(target, age, user, charge, method = 'GET') {
        const identity = target.kind === 'handle' ? target.value.toLowerCase() : target.path;
        const firstKey = feed ? JSON.stringify([identity, target.sort]) : identity;
        const key = target.cursor ? JSON.stringify([firstKey, target.cursor]) : firstKey;
        if (target.cursor) age = undefined;
        const hit = age && cache.get(key);
        if (hit && now() - hit.time <= parseInt(age, 10) * DAY) {
            return { ...hit.data, cached: true, cached_at: new Date(hit.time).toISOString(),
                credits_charged: 0, credits_remaining: user.credits };
        }
        const requestKey = key + '/' + (age || 'fresh');
        const shared = pending.get(requestKey);
        if (shared) {
            const result = await shared.request;
            return { ...result, credits_charged: 0,
                credits_remaining: shared.owner === user.id ? result.credits_remaining : user.credits };
        }
        const request = run(() => load(target, age, key, user, charge, method));
        pending.set(requestKey, { owner: user.id, request });
        try {
            return await request;
        } catch (error) {
            if (target.cursor && error.statusCode === 400 &&
                cache.get(firstKey)?.data.continuationToken === target.continuationToken) cache.delete(firstKey);
            if (error instanceof ProfileBusyError) alert('Queue', 503, method);
            else if (![400, 403].includes(error.statusCode) && !(feed?.video && error.statusCode === 404)) alert('Endpoint', statusOf(error), method);
            throw error;
        } finally {
            pending.delete(requestKey);
        }
    };
}

async function managedChannelFeed(name, target, key) {
    const params = { [target.kind]: target.value };
    if (name === 'shorts') params.sort = target.sort;
    if (target.cursor) params.continuationToken = target.cursor.token;
    const { data, status } = await axios.get('https://api.scrapecreators.com/v1/youtube/channel/' + name, {
        params, headers: { 'x-api-key': key, Accept: 'application/json' },
        maxRedirects: 0, signal: AbortSignal.timeout(15000), maxContentLength: 1024 * 1024,
        validateStatus: code => code === 200 || (target.cursor && [400, 422].includes(code))
    });
    if (status !== 200) expired();
    return data;
}

module.exports = { createChannelLookup, managedChannelFeed, getChannel: createChannelLookup() };
