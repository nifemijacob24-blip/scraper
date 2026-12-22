const axios = require('axios');
const cheerio = require('cheerio');
const { agentFor } = require('../services/instagram-basic-profile');

const handlePattern = /^[\w.]{1,24}$/;
const count = n => Number.isSafeInteger(n) && n >= 0;

function parseProfile(html, handle) {
    const $ = cheerio.load(html);
    if ($('[id*="captcha"],iframe[src*="captcha"]').length ||
        /verify to continue|log in to view|security check/i.test($('title').text())) throw Error('Blocked page');

    const full = $('script#__UNIVERSAL_DATA_FOR_REHYDRATION__').text();
    if (full) {
        const detail = JSON.parse(full).__DEFAULT_SCOPE__?.['webapp.user-detail'];
        if (detail?.statusCode === 0 && detail.userInfo?.user) return detail.userInfo;
    }
    const script = $('script#__FRONTITY_CONNECT_STATE__').text();
    if (!script) throw Error('Missing profile data');
    const page = JSON.parse(script).source?.data?.['/embed/@' + handle];
    const info = page?.userInfo;
    if (!info || page.isError || info.code !== 200) throw Error('Missing public creator');
    // The embed lists recent clips only. Its length is never a profile total.
    const { id, uniqueId, nickname, verified, signature, privateAccount, avatarThumbUrl } = info;
    return {
        user: { id, uniqueId, nickname, verified, signature, privateAccount, avatarThumb: avatarThumbUrl },
        stats: { followerCount: info.followerCount, followingCount: info.followingCount,
            heartCount: info.heartCount, heart: info.heartCount, videoCount: info.videoCount ?? null }
    };
}

async function readProfile({ handle }, proxy) {
    if (typeof handle !== 'string' || !handlePattern.test(handle)) throw Error('Invalid handle');
    const { data, headers } = await axios.get('https://www.tiktok.com/embed/@' + handle, {
        httpsAgent: agentFor(proxy), proxy: false, maxRedirects: 0, responseType: 'text',
        signal: AbortSignal.timeout(9600), maxContentLength: 2 * 1024 * 1024,
        headers: { Accept: 'text/html,application/xhtml+xml', 'Accept-Language': 'en-US,en;q=0.9',
            'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36' }
    });
    if (!/^text\/html\b/i.test(headers['content-type'])) throw Error('Unexpected document');
    return parseProfile(data, handle);
}

function normalize(raw, target, direct = false) {
    const user = raw?.user, stats = raw?.stats;
    if ((!direct && raw?.success !== true) || raw?.error ||
        typeof user?.id !== 'string' || !/^[1-9]\d{0,19}$/.test(user.id) ||
        typeof user.uniqueId !== 'string' || !handlePattern.test(user.uniqueId) ||
        (target.handle && user.uniqueId.toLowerCase() !== target.handle) ||
        (target.user_id && target.user_id !== user.id)) throw Error('Mismatched profile');
    if (user.privateAccount === true || user.secret === true) {
        throw Object.assign(Error('Unavailable'), { statusCode: 404 });
    }
    if (typeof user.nickname !== 'string' || !count(stats?.followerCount) || !count(stats.followingCount) ||
        !count(stats.heartCount ?? stats.heart) || (stats.videoCount != null && !count(stats.videoCount))) {
        throw Error('Incomplete profile');
    }
    const cached = !direct && (raw.cached === true || raw.cached_at != null);
    const data = { user, stats: { ...stats, videoCount: stats.videoCount ?? null }, cached,
        cached_at: cached ? raw.cached_at ?? null : null };
    return { data, cached, credits_charged: direct ? 1 : raw.credits_charged };
}

module.exports = { parseProfile, readProfile, normalize };
