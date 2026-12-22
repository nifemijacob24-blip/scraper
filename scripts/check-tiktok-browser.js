// Manual public-page check. No managed API requests, customer database or alerts.
const { addExtra } = require('playwright-extra');
const { chromium } = require('playwright');
const stealth = require('puppeteer-extra-plugin-stealth');
const { queues } = require('../src/services/instagram-basic-profile');

const origin = 'https://www.tiktok.com';
const paths = {
    keyword: '/search/video?q=coffee',
    users: '/search/user?q=coffee',
    followers: '/@tiktok'
};
const profiles = [
    { locale: 'en-US', width: 1366, height: 768 },
    { locale: 'en-GB', width: 1440, height: 900 }
];

function identify(url, mode, secUid) {
    const { origin: host, pathname, searchParams } = new URL(url);
    if (host !== origin) return;
    if (mode === 'followers') {
        if (pathname === '/api/user/list/' && secUid && searchParams.get('secUid') === secUid &&
            searchParams.get('scene') === '67') return 'followers';
        return;
    }
    if (!pathname.startsWith('/api/search/') || searchParams.get('keyword') !== 'coffee') return;
    if (Number(searchParams.get('offset')) !== 0) return;
    if (mode === 'keyword' && pathname === '/api/search/item/full/') return 'keyword';
    if (mode === 'users' && pathname === '/api/search/user/full/') return 'users';
    return 'otherSearch';
}

function inspect(data, kind) {
    if (!data || (data.status_code ?? data.statusCode) !== 0) return 'api-error';
    const rows = kind === 'keyword' ? data.item_list ?? data.itemList : data.user_list ?? data.userList;
    if (!Array.isArray(rows) || !rows.length) return 'no-rows';
    const ids = new Set();
    for (const row of rows) {
        const item = row?.aweme_info ?? row?.user_info ?? row?.user ?? row;
        const id = item?.uid ?? item?.aweme_id ?? item?.id;
        const author = kind === 'keyword' ? item?.author : item;
        if (typeof id !== 'string' || !/^[1-9]\d{0,24}$/.test(id) ||
            !(author?.uniqueId || author?.unique_id)) return 'missing-identity';
        if (kind === 'keyword' && (!item.video || !(item.stats || item.statistics))) return 'incomplete-video';
        ids.add(id);
    }
    const more = data.has_more ?? data.hasMore;
    if (![true, false, 1, 0].includes(more) || (more && !(data.cursor ?? data.minCursor ?? data.min_time))) {
        return 'missing-pagination';
    }
    // Identifiable first-page rows are a lead, not a verified API or compatible continuation.
    return { candidates: ids.size };
}

function pageState() {
    const text = document.body?.innerText ?? '';
    if (document.querySelector('[id*="captcha"],iframe[src*="captcha"]') ||
        /verify to continue|verify you are|security check|complete the puzzle/i.test(text)) return 'challenge';
    if (location.pathname.startsWith('/login') || /log in to (search|continue|view|see|tiktok|find)|sign in to (search|continue|view)|log in[\s\S]{0,35}to search/i.test(text) ||
        document.querySelector('[role="dialog"] input[type="password"]')) return 'login';
    if (/this account is private|followers list is private/i.test(text)) return 'private';
    if (/something went wrong|access denied|try again later/i.test(text)) return 'error-page';
    return '';
}

async function visit(page, mode, report) {
    let secUid, finish;
    const found = new Promise(resolve => { finish = resolve; });
    const target = origin + paths[mode];
    await page.route('**/*', route => {
        const request = route.request();
        if (['media', 'font', 'image'].includes(request.resourceType()) ||
            (request.isNavigationRequest() && request.frame() === page.mainFrame() && request.url() !== target)) {
            return route.abort();
        }
        return route.continue();
    });
    page.on('response', async response => {
        try {
            const kind = identify(response.url(), mode, secUid);
            if (!kind) return;
            if (kind === 'otherSearch') {
                report.otherSearch++;
                return;
            }
            report.apiStatus = response.status();
            if (!response.ok() || Number(response.headers()['content-length']) > 3 * 1024 * 1024) {
                return finish('unusable-response');
            }
            const body = await response.body();
            if (body.length > 3 * 1024 * 1024) return finish('oversize');
            finish(inspect(JSON.parse(body.toString('utf8')), kind));
        } catch { finish('invalid-json'); }
    });
    const doc = await page.goto(target, { waitUntil: 'commit', timeout: 13000 });
    report.http = doc?.status();
    if (!doc?.ok() || page.url() !== target) return 'navigation-failed';
    const blocked = page.waitForFunction(pageState, null, { polling: 500, timeout: 35000 })
        .then(handle => handle.jsonValue()).catch(() => 'no-results');
    if (mode === 'followers') {
        const button = page.locator('[data-e2e="followers-count"]').first();
        const ready = Promise.all([
            page.waitForLoadState('domcontentloaded', { timeout: 30000 }),
            button.waitFor({ state: 'visible', timeout: 30000 })
        ]).then(() => 'ready');
        const condition = await Promise.race([ready, blocked]);
        if (condition !== 'ready') return condition;
        const state = await page.evaluate(pageState);
        if (state) return state;
        secUid = await page.evaluate(() => {
            const raw = document.getElementById('__UNIVERSAL_DATA_FOR_REHYDRATION__')?.textContent;
            const user = raw && JSON.parse(raw).__DEFAULT_SCOPE__?.['webapp.user-detail']?.userInfo?.user;
            return user?.uniqueId === 'tiktok' && !user.privateAccount ? user.secUid : null;
        });
        if (!secUid) return 'no-public-profile';
        await button.click({ timeout: 5000 });
        report.openedFollowers = true;
    }
    const result = await Promise.race([found, blocked]);
    return await page.evaluate(pageState) || result;
}

async function attempt(mode, provider, proxyUrl, profile) {
    const { locale, width, height } = profile;
    const report = { mode, provider, locale, otherSearch: 0 };
    const start = performance.now();
    let browser, timer;
    try {
        const proxy = new URL(proxyUrl);
        const launcher = addExtra(chromium);
        launcher.use(stealth());
        browser = await launcher.launch({ channel: 'chromium', headless: true, timeout: 9000,
            proxy: { server: proxy.origin, username: decodeURIComponent(proxy.username),
                password: decodeURIComponent(proxy.password) } });
        // Rotate between visits only. Keep the navigation and its subrequests consistent.
        const page = browser.newPage({ locale, viewport: { width, height }, serviceWorkers: 'block',
            acceptDownloads: false, extraHTTPHeaders: { 'Accept-Language': locale + ',en;q=0.9' } });
        const deadline = new Promise(resolve => { timer = setTimeout(() => resolve('timeout'), 43000); });
        report.result = await Promise.race([page.then(p => visit(p, mode, report)), deadline]);
    } catch (error) {
        report.result = error.name === 'TimeoutError' ? 'timeout' : 'browser-failed';
    } finally {
        clearTimeout(timer);
        report.ms = Math.round(performance.now() - start);
        await browser?.close().catch(() => {});
    }
    return report;
}

async function main() {
    const [mode, choice] = process.argv.slice(2);
    if (!Object.hasOwn(paths, mode) || (choice && !['Decodo', 'Rayobyte'].includes(choice))) {
        throw Error('Invalid options');
    }
    const seen = new Set();
    let index = Object.keys(paths).indexOf(mode);
    for (const [provider, setting] of [['Decodo', 'PROXY_URL'], ['Rayobyte', 'RAYOBYTE_PROXY_URL']]) {
        const proxy = process.env[setting]?.trim();
        if (choice && provider !== choice) continue;
        if (!proxy || seen.has(proxy)) {
            console.log(provider, 'skipped, missing or duplicate proxy');
            continue;
        }
        seen.add(proxy);
        const profile = profiles[index++ % profiles.length];
        const result = await queues.runLookup(() => queues.runBrowser(() => attempt(mode, provider, proxy, profile)));
        console.log(JSON.stringify(result));
    }
}

if (require.main === module) {
    require('dotenv').config({ quiet: true });
    main().catch(() => {
        console.error('Usage: node scripts/check-tiktok-browser.js keyword|users|followers [Decodo|Rayobyte]');
        process.exitCode = 1;
    });
}

module.exports = { identify, inspect, pageState };
