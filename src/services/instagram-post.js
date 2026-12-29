const { parseEmbed, validPost } = require('../scrapers/instagram-post');
const { parsePostPage } = require('../scrapers/instagram-post-page');
const { publicHtml, basicProfileProxy } = require('./instagram-basic-profile');
const { proxyLookup } = require('./tiktok-proxies');
const { createMediaLookup } = require('./instagram-media');
const { ProfileBusyError } = require('./instagram-capacity');
const { notifyProfileFailure } = require('../utils/notifier');
const { POST_DOWNLOAD_COST } = require('./instagram-profile-credits');

async function scrapeCreators({ shortcode, region, trim, download_media, cache_max_age }) {
    const key = process.env.SCRAPE_CREATORS_API_KEY;
    if (!key) throw Error('Post fallback unavailable');
    const url = new URL('https://api.scrapecreators.com/v1/instagram/post');
    url.searchParams.set('url', 'https://www.instagram.com/p/' + shortcode + '/');
    if (region) url.searchParams.set('region', region);
    if (trim) url.searchParams.set('trim', 'true');
    if (download_media) url.searchParams.set('download_media', 'true');
    if (cache_max_age) url.searchParams.set('cache_max_age', cache_max_age);
    const response = await fetch(url, {
        headers: { 'x-api-key': key, Accept: 'application/json' },
        redirect: 'error', signal: AbortSignal.timeout(9800)
    });
    if (!response.ok) {
        const error = Error('Unable to retrieve Instagram post.');
        error.statusCode = [400, 404, 422, 429].includes(response.status) ||
            (response.status >= 500 && response.status <= 599) ? response.status : 502;
        throw error;
    }
    const payload = await response.json();
    if (payload?.success !== true) throw Error('Post lookup failed');
    return payload;
}

function createPostLookup({ fallback = scrapeCreators, runLookup, env = process.env, primary, backup,
    backupName, read = publicHtml, notify = notifyProfileFailure, now = Date.now } = {}) {
    const gateways = primary !== undefined || backup !== undefined ?
        { PROXY_URL: primary, [backupName === 'Oxylabs' ? 'OXYLABS_PROXY_URL' : 'RAYOBYTE_PROXY_URL']: backup } :
        { ...env, PROXY_URL: basicProfileProxy(env.PROXY_URL?.trim(), env.IG_BASIC_DECODO_PORT?.trim()) };
    const publicLookup = proxyLookup({
        env: gateways, now,
        async read({ shortcode, trim }, proxy) {
            const signal = AbortSignal.timeout(9500);
            const path = 'p/' + shortcode + '/';
            const html = await read(path + 'embed/', proxy, signal);
            const data = parseEmbed(html, shortcode, trim, true);
            if (data) return data;
            // Only try the heavier page for an actual Instagram embed. Both
            // requests share one deadline and stay on the same provider.
            if (!html.includes('PolarisEmbedSimple')) return;
            signal.throwIfAborted();
            return parsePostPage(await read(path, proxy, signal), shortcode, trim);
        },
        normalize(data) {
            if (!data) throw Error('Incomplete post response');
            return data;
        }
    });

    function warn(shortcode, stage, error) {
        const timeout = error.name === 'TimeoutError' || ['ERR_CANCELED', 'ETIMEDOUT'].includes(error.code);
        const status = timeout ? 504 : error.response?.status ?? error.statusCode;
        const statusCode = Number.isInteger(status) && status >= 300 && status <= 599 ? status : 502;
        Promise.resolve().then(() => notify({ stage, shortcode, statusCode,
            errorMsg: 'Instagram post lookup failed.' })).catch(() => {});
    }

    const health = new Map();
    return createMediaLookup(async params => {
        if (!params.region && !params.download_media) {
            let unavailable = 0;
            const data = await publicLookup(params, (stage, error) => warn(params.shortcode, stage, error),
                { onShell: () => { unavailable++; } });
            if (data) return { data };
            // One gateway can see a regional error. Require independent agreement.
            if (unavailable === 2) throw Object.assign(Error('Instagram post unavailable.'), { statusCode: 404 });
        }
        const mode = params.download_media ? 'download' : params.region ? 'regional' : 'standard';
        const state = health.get(mode) ?? { failures: 0, resumeAt: 0 };
        if (state.resumeAt > now()) throw Object.assign(Error('Post fallback unavailable'), { statusCode: 503 });
        health.set(mode, state);
        try {
            const start = performance.now();
            const result = await fallback(params);
            if (result?.success === false || result?.error ||
                !validPost(result?.data?.xdt_shortcode_media, params.shortcode)) {
                throw Object.assign(Error('Invalid post'), { statusCode: 502 });
            }
            if (performance.now() - start > 10000) throw Object.assign(Error('Timeout'), { statusCode: 504 });
            state.failures = state.resumeAt = 0;
            return result;
        } catch (error) {
            if (error instanceof ProfileBusyError) throw error;
            if ([400, 404, 422].includes(error.statusCode)) {
                state.failures = 0;
                throw error;
            }
            warn(params.shortcode, 'ScrapeCreators', error);
            if (++state.failures >= 3) {
                state.failures = 0;
                state.resumeAt = now() + 300000;
            }
            throw error;
        }
    }, runLookup, params => params.download_media ? POST_DOWNLOAD_COST : 1);
}

module.exports = { createPostLookup, getPostDetails: createPostLookup() };
