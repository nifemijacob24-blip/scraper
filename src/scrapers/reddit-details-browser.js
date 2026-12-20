const { chromium } = require('playwright');
const cheerio = require('cheerio');
const { publicFields, pageRules } = require('./reddit-details');

const origin = 'https://old.reddit.com';
const maxDocument = 2 * 1024 * 1024;

// Only use the community sidebar for counts and rules. Posts and the
// "users here now" counter describe different things.
function sidebar(name, html) {
    const $ = cheerio.load(html);
    const box = $('.side .titlebox').first();
    const display = box.find('.redditname a').first().text().trim().replace(/^\/?r\//i, '');
    if (display.toLowerCase() !== name.toLowerCase() ||
        /^(?:login|log in|challenge|access denied|blocked)\b/i.test($('title').text().trim()) ||
        $('#private-subreddit, .interstitial, form[action*="captcha"]').length) {
        throw Error('Unavailable sidebar');
    }
    const number = box.find('.subscribers .number').first().text().trim();
    const id = box.find('[data-fullname^="t5_"]').first().attr('data-fullname') ||
        $('#siteTable .thing[data-subreddit-fullname]').filter((_, el) =>
            $(el).attr('data-subreddit')?.toLowerCase() === name.toLowerCase()
        ).first().attr('data-subreddit-fullname');
    const markdown = box.find('.usertext-body .md').first();
    const fields = publicFields(name, {
        subreddit_id: id, display_name: display,
        subscribers: /^(?:\d+|\d{1,3}(?:,\d{3})+)$/.test(number) ? Number(number.replaceAll(',', '')) : null,
        created_at: box.find('.age time[datetime], .bottom time[datetime]').first().attr('datetime'),
        description: $('meta[name="description"]').attr('content') || markdown.text().trim(),
        icon_img: $('meta[property="og:image"]').attr('content'),
        header_img: $('#header-img').attr('src'),
        rules: pageRules($, markdown, name)
    });
    for (const key of ['icon_img', 'header_img']) {
        const url = fields[key];
        if (url?.startsWith('//')) fields[key] = 'https:' + url;
        if (!fields[key]?.startsWith('https://')) fields[key] = null;
    }
    return fields;
}

async function readPage(page, name) {
    const target = origin + '/r/' + name + '/';
    await page.route('**/*', route => {
        const request = route.request();
        const url = new URL(request.url());
        const type = request.resourceType();
        const allowed = request.method() === 'GET' && (
            (type === 'document' && url.href === target && request.frame() === page.mainFrame()) ||
            (type === 'script' && url.origin === 'https://www.redditstatic.com')
        );
        return allowed ? route.fallback() : route.abort();
    });
    const doc = await page.goto(target, { waitUntil: 'domcontentloaded', timeout: 10000 });
    if (!doc?.ok()) throw Object.assign(Error('Page unavailable'), { statusCode: doc?.status() });
    if (page.url() !== target || !doc.headers()['content-type']?.includes('text/html') ||
        Number(doc.headers()['content-length']) > maxDocument) throw Error('Unexpected document');
    const html = await page.evaluate(limit => {
        const source = document.documentElement.outerHTML;
        return source.length <= limit ? source : null;
    }, maxDocument);
    if (!html || Buffer.byteLength(html) > maxDocument) throw Error('Oversized document');
    if (page.url() !== target) throw Error('Unexpected navigation');
    return sidebar(name, html);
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
