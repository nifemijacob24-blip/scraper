const { addExtra } = require('playwright-extra');
const cheerio = require('cheerio');

// Isolate this launcher from the plugins registered by other scrapers in server.js.
const chromium = addExtra(require('playwright').chromium);
chromium.use(require('puppeteer-extra-plugin-stealth')());

function validHandle(value) {
    return typeof value === 'string' && /^[a-z0-9_](?:[a-z0-9_.]{0,28}[a-z0-9_])?$/i.test(value);
}

const profileFields = [
    'username', 'full_name', 'profile_pic_url', 'profile_pic_url_hd', 'hd_profile_pic_url_info',
    'is_private', 'is_verified', 'biography', 'external_url', 'bio_links', 'pronouns',
    'is_business_account', 'category_name', 'is_professional_account', 'account_badges',
    'is_memorialized', 'is_unpublished', 'text_post_app_badge_label', 'show_text_post_app_badge',
    'latest_reel_media', 'linked_fb_info'
];

function isCount(n) {
    return Number.isSafeInteger(n) && n >= 0;
}

// Only read profile roots. Nested comments, suggestions and post owners are unrelated.
function extractProfile(json, id, handle) {
    const data = json?.data;
    const users = [data?.xig_user_by_username, data?.xig_user_by_igid_v2, data?.user,
        data?.xdt_api__v1__users__web_profile_info?.user, data?.xdt_api__v1__users__info?.user,
        json?.user, json?.graphql?.user];
    for (const user of users) {
        if (!user || String(user.pk ?? user.id) !== id ||
            !validHandle(user.username) || user.username.toLowerCase() !== handle.toLowerCase() ||
            typeof user.is_private !== 'boolean' || typeof user.full_name !== 'string' ||
            typeof user.profile_pic_url !== 'string' || !user.profile_pic_url) continue;
        const follower_count = user.follower_count ?? user.edge_followed_by?.count;
        const following_count = user.following_count ?? user.edge_follow?.count;
        if (!isCount(follower_count) || !isCount(following_count)) continue;

        // The Relay node id can be different from the public numeric Instagram id.
        const result = { pk: id, id, follower_count, following_count };
        for (const field of profileFields) {
            if (user[field] !== undefined) result[field] = user[field];
        }
        const count = user.media_count ?? user.edge_owner_to_timeline_media?.count;
        result.media_count = isCount(count) ? count : null;
        return result;
    }
}

// The first GraphQL responses may arrive as preloaded Relay results in the document.
// Walk only the envelope, never search timeline edges for a matching username.
function* preloadedResults(root) {
    const stack = [root];
    while (stack.length) {
        const node = stack.pop();
        if (!node || typeof node !== 'object') continue;
        if (Array.isArray(node)) {
            for (const child of node) stack.push(child);
        } else {
            if (node.result?.data) yield node.result;
            if (node.require) stack.push(node.require);
            if (node.__bbox) stack.push(node.__bbox);
        }
    }
}

function* documentResults($, id) {
    for (const script of $('script[type="application/json"]')) {
        const text = $(script).text();
        if (id && (!text.includes(id) || !text.includes('profile_pic_url'))) continue;
        if (!text.includes('profile_pic_url') && !text.includes('comments_connection') && !text.includes('timeline_connection') &&
            !text.includes('highlights_connection') && !text.includes('edge_owner_to_timeline_media') &&
            !text.includes('xig_polaris_media')) continue;
        let json;
        try {
            json = JSON.parse(text);
        } catch {
            continue;
        }
        yield* preloadedResults(json);
    }
}

// Instagram can serve its profile 404 route in a successful HTML document.
function checkProfilePage(html) {
    if (!html.includes('PolarisErrorRoot.entrypoint') || !html.includes('show_lox_redesigned_404_page')) return;
    for (const script of html.matchAll(/<script\b[^>]*type="application\/json"[^>]*>([\s\S]*?)<\/script>/gi)) {
        if (!script[1].includes('PolarisErrorRoot.entrypoint')) continue;
        let root;
        try { root = JSON.parse(script[1]); } catch { continue; }
        const stack = [root];
        while (stack.length) {
            const node = stack.pop();
            if (!node || typeof node !== 'object') continue;
            const props = node.props;
            if (node.entryPoint?.__dr === 'PolarisErrorRoot.entrypoint' &&
                props?.page_logging?.name === 'httpErrorPage' && props.page_type === 'PROFILE' &&
                props.show_lox_redesigned_404_page === true && props.failure_reason === null && props.restricted_age === null) {
                throw Object.assign(Error('Instagram profile not found.'), { statusCode: 404 });
            }
            for (const child of Object.values(node)) if (child && typeof child === 'object') stack.push(child);
        }
    }
}

function extractDocument(html, id, handle) {
    checkProfilePage(html);
    const $ = cheerio.load(html);
    for (const result of documentResults($, id)) {
        const profile = extractProfile(result, id, handle);
        if (!profile) continue;
        fillPostCount($('meta[property="og:description"]').attr('content'), profile, handle);
        return profile;
    }
}

function fillPostCount(description, profile, handle) {
    // Some public profiles publish the post total only in Open Graph metadata.
    // Accept a whole number for the same handle, never expand rounded K/M counts.
    if (description && profile.media_count === null) {
        const count = description.match(/Following,\s+(\d{1,3}(?:,\d{3})+|\d+)\s+Posts?\b/i);
        if (count && description.toLowerCase().includes('(@' + handle.toLowerCase() + ')')) {
            const n = Number(count[1].replace(/,/g, ''));
            if (isCount(n)) profile.media_count = n;
        }
    }
}

const apiHosts = new Set(['www.instagram.com', 'i.instagram.com', 'graphql.instagram.com']);
const skip = new Set(['image', 'font', 'media', 'stylesheet']);

async function readPublicPage(page, id, handle, parser) {
    const target = 'https://www.instagram.com/' + handle.toLowerCase() + '/';
    const onProfile = () => page.url().split('?')[0].toLowerCase() === target;
    let releaseScripts, finish;
    const scripts = new Promise(resolve => { releaseScripts = resolve; });
    const captured = new Promise(resolve => { finish = resolve; });

    await page.route('**/*', async route => {
        const type = route.request().resourceType();
        if (skip.has(type)) return route.abort();
        if (type === 'document' && route.request().url().split('?')[0].toLowerCase() !== target) {
            return route.abort();
        }
        if (type === 'script' && !await scripts) return route.abort();
        return route.continue();
    });
    page.on('response', async response => {
        try {
            if (!response.ok() || !['fetch', 'xhr'].includes(response.request().resourceType())) return;
            const url = new URL(response.url());
            if (url.protocol !== 'https:' || !apiHosts.has(url.hostname) ||
                !/\/(graphql|api\/v1\/users)(\/|$)/.test(url.pathname) ||
                Number(response.headers()['content-length']) > 3000000) return;
            const user = parser.fromJson(await response.json(), id, handle);
            if (user) finish(user);
        } catch {
            // Unrelated responses may be non-JSON or cancelled during navigation.
        }
    });

    try {
        // Wait for the network response only. DOMContentLoaded could need deferred scripts.
        const doc = await page.goto(target, { waitUntil: 'commit', timeout: 12000 });
        if (!doc?.ok() || !onProfile() || !doc.headers()['content-type']?.includes('text/html')) return;
        const html = await doc.text();
        if (!onProfile() || /<title[^>]*>\s*(?:login|log in|challenge|checkpoint)\b/i.test(html)) return;
        const profile = parser.fromHtml(html, id, handle);
        if (profile) return profile;

        releaseScripts(true);
        const result = await captured;
        if (onProfile()) return result;
    } finally {
        releaseScripts(false);
    }
}

async function browserLookup(id, handle, proxyUrl = process.env.PROXY_URL,
    parser = { fromJson: extractProfile, fromHtml: extractDocument }, budget = 9400) {
    if (!validHandle(handle)) return;
    const proxy = new URL(proxyUrl);
    let browser, timer;
    try {
        const start = performance.now();
        browser = await chromium.launch({
            headless: true, timeout: Math.min(8000, budget),
            proxy: { server: proxy.origin, username: decodeURIComponent(proxy.username),
                password: decodeURIComponent(proxy.password) }
        });
        const deadline = new Promise(resolve => { timer = setTimeout(resolve, Math.max(1, budget - (performance.now() - start))); });
        const task = browser.newPage({ serviceWorkers: 'block', locale: 'en-US' })
            .then(page => readPublicPage(page, id, handle, parser));
        return await Promise.race([task, deadline]);
    } finally {
        clearTimeout(timer);
        await browser?.close().catch(() => {});
    }
}

module.exports = { browserLookup, extractProfile, extractDocument, validHandle, documentResults, fillPostCount, checkProfilePage };
