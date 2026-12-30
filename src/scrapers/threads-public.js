const { chromium } = require('playwright');
const cheerio = require('cheerio');

const origin = 'https://www.threads.com';
const maxBytes = 6 * 1024 * 1024;

function records(html, kind) {
    const $ = cheerio.load(html, { xml: { xmlMode: false } });
    const results = [];
    function visit(value, depth) {
        if (!value || typeof value !== 'object' || depth > 24) return;
        if (value.__bbox?.result?.data) {
            if (kind !== 'search' || !value.__bbox.result.errors?.length) results.push(value.__bbox.result.data);
            return;
        }
        for (const item of Object.values(value)) visit(item, depth + 1);
    }
    $('script[type="application/json"]').each((_, script) => {
        const source = $(script).html();
        if (!source.includes('__bbox')) return;
        try { visit(JSON.parse(source), 0); } catch {}
    });
    return results;
}

function extract(kind, results, target) {
    if (kind === 'users') {
        const connection = results.find(r => r?.xdt_api__v1__users__search_connection)?.xdt_api__v1__users__search_connection;
        const edges = connection?.edges;
        if (edges?.length) return { users: edges.map(edge => edge.node) };
        if (Array.isArray(edges) && !connection.inform_module && typeof connection.rank_token === 'string' &&
            connection.rank_token.trim() && !connection.page_info?.has_next_page) return { users: [] };
        return;
    }
    if (kind === 'profile' || kind === 'posts') {
        const user = results.find(r => r.user?.username?.toLowerCase() === target.handle)?.user;
        if (!user) return;
        if (kind === 'profile') return user;
        if (user.text_post_app_is_private) throw Object.assign(Error('Private'), { statusCode: 404 });
        const feed = results.find(r => r.mediaData?.edges)?.mediaData;
        if (!feed?.edges.length) return;
        return { posts: feed.edges.flatMap(edge => edge.node.thread_items.map(item => item.post)) };
    }
    if (kind === 'search') {
        const feed = results.find(r => r.searchResults?.edges)?.searchResults;
        if (Array.isArray(feed?.edges) && !feed.edges.length && !feed.inform_module &&
            feed.page_info?.has_next_page === false && feed.page_info.end_cursor == null) return { posts: [] };
        if (!feed?.edges.length) return;
        return { posts: feed.edges.map(edge => edge.node.thread.thread_items[0].post) };
    }
    const post = results.find(r => r.media?.code === target.url.split('/').pop())?.media;
    if (!post) return;
    const parts = results.filter(r => r.media?.id === post.id).map(r => r.media.text_post_app_info);
    const replies = parts.find(info => info?.direct_replies)?.direct_replies;
    if (!Array.isArray(replies?.edges) && post.text_post_app_info?.direct_reply_count !== 0) return;
    const own = parts.find(info => info?.self_thread?.posts?.edges)?.self_thread.posts.edges;
    const related = results.find(r => r.relatedPosts?.threads)?.relatedPosts.threads;
    return {
        post,
        comments: (replies?.edges || []).flatMap(edge => edge.node.posts.edges.map(entry => entry.node)),
        threadItems: (own || []).map(edge => edge.node).filter(item => item.id !== post.id),
        relatedPosts: (related || []).map(thread => thread.thread_items[0].post)
    };
}

async function read(kind, target, proxy) {
    const gateway = new URL(proxy);
    const url = new URL(target.url || (target.handle ? '/@' + target.handle : '/search'), origin);
    if (kind === 'search') url.searchParams.set('q', target.query);
    const start = performance.now();
    const remaining = () => Math.max(1, Math.floor(9300 - (performance.now() - start)));
    const browser = await chromium.launch({ timeout: remaining(), proxy: {
        server: gateway.origin, username: decodeURIComponent(gateway.username), password: decodeURIComponent(gateway.password)
    } });
    let timer;
    try {
        const task = async () => {
            const page = await browser.newPage();
            await page.route('**/*', route => ['image', 'media', 'font', 'stylesheet'].includes(route.request().resourceType()) ?
                route.abort() : route.continue());
            let result;
            if (kind === 'users') {
                await page.goto(url.href, { waitUntil: 'commit', timeout: remaining() });
                const input = page.locator('input').first();
                await input.waitFor({ state: 'visible', timeout: remaining() });
                const users = page.waitForResponse(async r => {
                    const actual = new URL(r.url());
                    if (!r.ok() || actual.origin !== origin || actual.pathname !== '/api/graphql' ||
                        Number(r.headers()['content-length']) > maxBytes) return false;
                    const variables = new URLSearchParams(r.request().postData()).get('variables');
                    try { if (JSON.parse(variables)?.query !== target.query) return false; } catch { return false; }
                    const body = await r.body();
                    if (body.length > maxBytes) return false;
                    const rows = [];
                    for (const line of body.toString().split('\n')) {
                        try {
                            const payload = JSON.parse(line.replace(/^for \(;;\);/, ''));
                            if (payload.errors?.length) return false;
                            if (payload.data) rows.push(payload.data);
                        } catch {}
                    }
                    const match = extract(kind, rows, target);
                    if (match) result = match;
                    return !!match;
                }, { timeout: remaining() });
                await Promise.all([users, input.fill(target.query, { timeout: remaining() })]);
                return result;
            }
            const response = page.waitForResponse(async r => {
                if (!r.ok() || r.request().resourceType() !== 'document' || r.frame() !== page.mainFrame()) return false;
                const actual = new URL(r.url());
                if (actual.origin !== origin || actual.pathname !== url.pathname ||
                    actual.searchParams.get('q') !== url.searchParams.get('q') ||
                    Number(r.headers()['content-length']) > maxBytes) return false;
                const bytes = await r.body();
                if (bytes.length > maxBytes) return false;
                const match = extract(kind, records(bytes.toString(), kind), target);
                if (match) result = match;
                return !!match;
            }, { timeout: remaining() });
            await Promise.all([response, page.goto(url.href, { waitUntil: 'commit', timeout: remaining() })]);
            return result;
        };
        return await Promise.race([task(), new Promise((_, reject) => {
            timer = setTimeout(() => reject(Object.assign(Error('Timeout'), { statusCode: 504 })), remaining());
        })]);
    } finally {
        clearTimeout(timer);
        await browser.close();
    }
}

module.exports = { read, extract, records };
