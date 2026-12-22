const { chromium } = require('playwright');
const { communityPage, sidebar } = require('./reddit-details');

const origin = 'https://www.reddit.com';
const maxDocument = 4 * 1024 * 1024;

async function readPage(page, name) {
    const target = origin + '/r/' + name + '/';
    await page.route('**/*', route => {
        const request = route.request();
        const url = new URL(request.url());
        const type = request.resourceType();
        const allowed = request.method() === 'GET' && (
            (type === 'document' && url.href === target && request.frame() === page.mainFrame()) ||
            (type === 'script' && [origin, 'https://www.redditstatic.com'].includes(url.origin)) ||
            (['xhr', 'fetch'].includes(type) && url.origin === origin)
        );
        return allowed ? route.fallback() : route.abort();
    });
    const doc = await page.goto(target, { waitUntil: 'domcontentloaded', timeout: 10000 });
    if (!doc?.ok()) throw Object.assign(Error('Page unavailable'), { statusCode: doc?.status() });
    if (!doc.headers()['content-type']?.includes('text/html') ||
        Number(doc.headers()['content-length']) > maxDocument) throw Error('Unexpected document');
    // The header and rules can render separately. Stop early on an interstitial.
    const state = await page.waitForFunction(() => {
        if ((document.forms.length && !document.querySelector('shreddit-app, shreddit-subreddit-header, .side .titlebox') &&
            /challenge/i.test(document.documentElement.outerHTML)) ||
            /prove your humanity|challenge|access denied|log in to reddit|request blocked/i.test(document.title) ||
            document.querySelector('shreddit-interstitial, form[action*="captcha"], form[action*="challenge"], form input[name="challenge"]')) return 'blocked';
        if (document.querySelector('shreddit-subreddit-header') &&
            document.querySelector('shreddit-subreddit-rules [slot="title"], shreddit-subreddit-sidebar, [data-testid="community-details"]')) return 'modern';
        if (document.querySelector('.side .titlebox .subscribers')) return 'classic';
    }, undefined, { timeout: 6500, polling: 200 });
    const layout = await state.jsonValue();
    if (page.url() !== target || layout === 'blocked') throw Object.assign(Error('Community page unavailable'), { statusCode: 403 });
    const html = await page.evaluate(limit => {
        const source = document.documentElement.outerHTML;
        return source.length <= limit ? source : null;
    }, maxDocument);
    if (!html || Buffer.byteLength(html) > maxDocument) throw Error('Oversized document');
    if (page.url() !== target) throw Error('Unexpected navigation');
    return layout === 'modern' ? communityPage(name, html) : sidebar(name, html);
}

async function readBrowserDetails(name, proxyUrl, launcher = chromium) {
    if (!/^[a-z0-9_]{2,21}$/i.test(name)) throw Error('Invalid community');
    const proxy = new URL(proxyUrl);
    let browser, timer;
    try {
        browser = await launcher.launch({
            headless: true, timeout: 8000,
            proxy: { server: proxy.origin, username: decodeURIComponent(proxy.username),
                password: decodeURIComponent(proxy.password) }
        });
        const deadline = new Promise((_, reject) => {
            timer = setTimeout(() => reject(Object.assign(Error('Browser timeout'), { statusCode: 504 })), 15000);
        });
        const page = browser.newPage({ serviceWorkers: 'block', acceptDownloads: false, locale: 'en-US' });
        return await Promise.race([page.then(p => readPage(p, name)), deadline]);
    } finally {
        clearTimeout(timer);
        await browser?.close().catch(() => {});
    }
}

module.exports = { readBrowserDetails, sidebar };
