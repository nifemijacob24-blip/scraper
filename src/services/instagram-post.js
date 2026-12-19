const { validPost } = require('../scrapers/instagram-post');
const { backupSettings } = require('./instagram-basic-profile');
const { createEmbedReader, createMediaLookup } = require('./instagram-media');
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
        signal: AbortSignal.timeout(20000)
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

function createPostLookup({ fallback = scrapeCreators, runLookup, ...options } = {}) {
    const readEmbed = createEmbedReader(options);
    return createMediaLookup(async params => {
        const data = !params.region && !params.download_media && await readEmbed(params);
        const result = data ? { data } : await fallback(params);
        if (!validPost(result?.data?.xdt_shortcode_media, params.shortcode)) throw Error('Invalid post');
        return result;
    }, runLookup, params => params.download_media ? POST_DOWNLOAD_COST : 1);
}

module.exports = { createPostLookup, getPostDetails: createPostLookup(backupSettings(process.env)) };
