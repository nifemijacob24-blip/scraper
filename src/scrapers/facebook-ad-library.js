const { chromium } = require('playwright');
const { results } = require('./facebook-public');

const base = 'https://www.facebook.com/ads/library/';

function libraryUrl(target) {
    const url = new URL(base);
    if (target.id) {
        url.searchParams.set('id', target.id);
        return url;
    }
    const params = {
        active_status: (target.status || 'ACTIVE').toLowerCase(),
        ad_type: target.ad_type || 'all', country: target.country || 'ALL',
        ...(target.pageId ? { view_all_page_id: target.pageId, search_type: 'page' } :
            { q: target.query, search_type: target.search_type || 'keyword_unordered' })
    };
    if (target.media_type) params.media_type = target.media_type.toLowerCase();
    if (target.language) params['content_languages[0]'] = target.language.toLowerCase();
    if (target.start_date) params['start_date[min]'] = target.start_date;
    if (target.end_date) params['start_date[max]'] = target.end_date;
    if (target.sort_by) {
        params['sort_data[mode]'] = target.sort_by;
        params['sort_data[direction]'] = 'desc';
    }
    url.search = new URLSearchParams(params);
    return url;
}

// Only accept the requested public library view. A browser can automatically
// navigate a second time while loading it. Never follow a login or challenge.
async function readLibrary(target, proxyUrl) {
    const proxy = new URL(proxyUrl);
    const url = libraryUrl(target);
    const start = performance.now();
    let browser, timer;
    try {
        browser = await chromium.launch({
            headless: true, timeout: 5500,
            proxy: { server: proxy.origin, username: decodeURIComponent(proxy.username),
                password: decodeURIComponent(proxy.password) }
        });
        const deadline = new Promise((_, reject) => {
            timer = setTimeout(() => reject(Object.assign(Error('Timeout'), { statusCode: 504 })),
                Math.max(1, 9400 - (performance.now() - start)));
        });
        async function load() {
            const page = await browser.newPage({ locale: 'en-US', serviceWorkers: 'block' });
            let documents = 0, received = false;
            await page.route('**/*', route => {
                const request = route.request();
                const next = new URL(request.url());
                const type = request.resourceType();
                const allowed = type === 'document' ?
                    ++documents <= 2 && next.origin + next.pathname === base && request.frame() === page.mainFrame() :
                    !received && next.protocol === 'https:' && /(^|\.)(facebook\.com|fbcdn\.net)$/.test(next.hostname) &&
                    !['image', 'font', 'media', 'stylesheet'].includes(type);
                return (allowed ? route.continue() : route.abort()).catch(() => {});
            });
            const response = page.waitForResponse(r => {
                if (r.request().resourceType() !== 'document' || r.frame() !== page.mainFrame()) return false;
                if (r.status() === 403 && documents === 1) return false;
                received = true;
                return true;
            }, { timeout: 9400 });
            const [doc] = await Promise.all([response, page.goto(url.href, { waitUntil: 'commit', timeout: 9400 })]);
            const address = new URL(doc.url());
            if (doc.status() !== 200 || address.origin + address.pathname !== base ||
                [...url.searchParams].some(([k, v]) => address.searchParams.get(k) !== v) ||
                !doc.headers()['content-type']?.includes('text/html') || Number(doc.headers()['content-length']) > 6 * 1024 * 1024) {
                throw Error('Ad page unavailable');
            }
            const body = await doc.body();
            if (body.length > 6 * 1024 * 1024) throw Error('Oversized library page');
            return body.toString('utf8');
        }
        return await Promise.race([load(), deadline]);
    } finally {
        clearTimeout(timer);
        await browser?.close().catch(() => {});
    }
}

function matchesView(html, target) {
    const params = libraryUrl(target).searchParams;
    for (const script of html.matchAll(/<script\b[^>]*type="application\/json"[^>]*>([\s\S]*?)<\/script>/gi)) {
        if (!script[1].includes('entryPointParams')) continue;
        let root;
        try { root = JSON.parse(script[1]); } catch { continue; }
        const stack = [root];
        while (stack.length) {
            const node = stack.pop();
            if (!node || typeof node !== 'object') continue;
            if (Array.isArray(node)) {
                for (const child of node) stack.push(child);
                continue;
            }
            stack.push(node.require, node.__bbox);
            const view = node.entryPointRoot?.entryPointParams;
            if (!view || view.deeplinkAdID != null || view.country !== params.get('country') ||
                view.searchType !== params.get('search_type') || view.activeStatus !== params.get('active_status') ||
                view.adType !== params.get('ad_type') || view.mediaType !== (params.get('media_type') || 'all') ||
                (view.sortData?.mode || 'total_impressions') !== (target.sort_by || 'total_impressions') ||
                (view.startDate?.min || null) !== (target.start_date || null) ||
                (view.startDate?.max || null) !== (target.end_date || null) ||
                (view.contentLanguages || []).join(',') !== (target.language || '').toLowerCase()) continue;
            if (target.pageId ? view.viewAllPageID === target.pageId : view.queryString === target.query) return true;
        }
    }
    return false;
}

function iso(seconds) {
    if (seconds == null) return null;
    if (!Number.isSafeInteger(seconds) || seconds <= 0) throw Error('Invalid ad date');
    return new Date(seconds * 1000).toISOString();
}

function eligible(ad) {
    return ad?.gated_type === 'ELIGIBLE' && ad.contains_sensitive_content !== true && !ad.page_is_deleted;
}

function emptyCompanyPage(data, connection) {
    if (!Array.isArray(connection?.edges) || connection.edges.length) return false;
    const info = connection.page_info;
    if (typeof info?.has_next_page !== 'boolean') return false;
    if (connection.count === 0) return !info.has_next_page;
    if (info.has_next_page && (typeof info.end_cursor !== 'string' || !info.end_cursor.trim())) return false;

    // A matched, healthy page can advertise a raw count with or without a continuation
    // while returning no public rows. Check the page metadata in the same result.
    const page = data.ad_library_page_info?.page_info;
    return Number.isSafeInteger(connection.count) && connection.count > 0 &&
        data.ad_library_system_status?.system_status?.status === 'NO_KNOWN_ISSUES' &&
        page?.page_is_deleted === false && page.has_blank_ads === false && page.hidden_ads === 0;
}

function parseLibrary(html, kind, target) {
    if (kind !== 'ad' && !matchesView(html, target)) throw Error('Unexpected library filters');
    let failure = 'Incomplete public ads';
    for (const { data, errors } of results(html)) {
        const main = data.ad_library_main;
        if (kind === 'company' && main?.search_results_connection) {
            if (data.xfb_ad_library_is_captcha_required === true) failure = 'Library challenge';
            else if (errors?.length) failure = 'Library response errors';
            else if (main.search_results_connection.edges?.length === 0) failure = 'Unverified empty ads';
        }
        if (!main || errors?.length || data.xfb_ad_library_is_captcha_required !== false) continue;
        if (kind === 'ad') {
            const ad = main.deeplink_ad_archive_result?.deeplink_ad_archive;
            if (!eligible(ad) || ad.ad_archive_id !== target.id) continue;
            return { success: true, adArchiveID: ad.ad_archive_id, snapshot: ad.snapshot,
                pageID: ad.page_id, pageName: ad.page_name, isActive: ad.is_active,
                publisherPlatform: ad.publisher_platform, startDateString: iso(ad.start_date),
                endDateString: iso(ad.end_date), aaa_info: ad.aaa_info };
        }
        const connection = main.search_results_connection;
        const info = connection?.page_info;
        // Facebook can include an end_cursor even when there is no next page.
        if (kind === 'company' && emptyCompanyPage(data, connection)) {
            return { success: true, has_more: false, results: [], cursor: null };
        }
        if (!Number.isSafeInteger(connection?.count) || connection.count < 1 ||
            !Array.isArray(connection.edges) || !connection.edges.length || typeof info?.has_next_page !== 'boolean' ||
            (info.has_next_page && (typeof info.end_cursor !== 'string' || !info.end_cursor.trim()))) continue;
        const rows = [];
        for (const edge of connection.edges) {
            const group = edge?.node?.collated_results;
            if (!Array.isArray(group) || !group.length || !group.every(eligible)) throw Error('Incomplete ad group');
            for (const ad of group) rows.push(ad);
        }
        return { success: true, searchResultsCount: connection.count,
            cursor: info.has_next_page ? info.end_cursor : null,
            [kind === 'search' ? 'searchResults' : 'results']: rows };
    }
    throw Error(failure);
}

module.exports = { readLibrary, parseLibrary, libraryUrl };
