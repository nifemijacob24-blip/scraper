const axios = require('axios');
const cheerio = require('cheerio');
const { agentFor } = require('../services/instagram-basic-profile');
const { addExtra } = require('playwright-extra');
const chromium = addExtra(require('playwright').chromium);
chromium.use(require('puppeteer-extra-plugin-stealth')());

const validHandle = value => typeof value === 'string' && /^[a-z0-9_.]{1,24}$/.test(value) && !value.endsWith('.');
const id = value => typeof value === 'string' && /^[1-9]\d{0,19}$/.test(value);
const count = value => Number.isSafeInteger(value) && value >= 0;
const pick = (obj, keys) => Object.fromEntries(keys.filter(k => obj?.[k] != null).map(k => [k, obj[k]]));

function unavailable() {
    throw Object.assign(Error('Unavailable'), { statusCode: 404 });
}

function normalize(raw, { handle }, direct = false) {
    const state = raw?.LiveRoom;
    const info = direct ? state?.liveRoomUserInfo : raw?.liveRoomUserInfo;
    const user = direct ? info?.user : info;
    const room = direct ? info?.liveRoom : raw?.liveRoom;
    if (!direct && (raw?.success !== true || raw.error)) throw Error('Invalid response');
    if (direct && (state?.needLogin || state?.showLiveGate || state?.isAgeGateRoom)) unavailable();
    if (!id(user?.id) || user.uniqueId?.toLowerCase() !== handle) throw Error('Unknown account');
    if (user.secret || room?.liveSubOnly || room?.paidEvent?.paid_type > 0) unavailable();
    const status = room?.status ?? user.status;
    if (room && user.status != null && user.status !== room.status) throw Error('Conflicting room');
    const live = status === 2;
    if (!direct && raw.is_live != null && raw.is_live !== live) throw Error('Conflicting live status');
    if (!live && status !== 4 && (direct || raw.is_live !== false || room)) throw Error('Unknown status');
    if (live && (!id(user.roomId) || !room || typeof room.title !== 'string' || !count(room.startTime) ||
        !room.startTime || !count(room.liveRoomStats?.userCount))) throw Error('Incomplete room');
    const liveRoomUserInfo = {
        ...pick(user, ['avatarLarger', 'avatarMedium', 'avatarThumb', 'id', 'nickname', 'secUid', 'secret',
            'uniqueId', 'verified', 'roomId', 'signature', 'status', 'followStatus']),
        ...pick(direct ? info.stats : user, ['followingCount', 'followerCount'])
    };
    const liveRoom = room ? pick(room, ['coverUrl', 'squareCoverImg', 'title', 'startTime', 'status',
        'paidEvent', 'liveSubOnly', 'liveRoomMode', 'hashTagId', 'gameTagId', 'liveRoomStats',
        'streamData', 'streamId', 'multiStreamScene', 'multiStreamSource', 'hevcStreamData']) : null;
    return { data: { liveRoomUserInfo, liveRoom },
        cached: !direct && (raw.cached === true || raw.cached_at != null),
        credits_charged: direct ? 1 : raw.credits_charged };
}

async function readLiveHttp({ handle }, proxyUrl) {
    if (!validHandle(handle)) throw Error('Invalid handle');
    const { data, status, headers } = await axios.get('https://www.tiktok.com/@' + handle + '/live', {
        httpsAgent: agentFor(proxyUrl), proxy: false, maxRedirects: 0,
        signal: AbortSignal.timeout(9500), maxContentLength: 2 * 1024 * 1024,
        responseType: 'text', headers: {
            Accept: 'text/html,application/xhtml+xml', 'Accept-Language': 'en-US,en;q=0.9',
            'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'
        }
    });
    if (status !== 200 || !/^text\/html\b/i.test(headers['content-type'])) throw Error('Unexpected document');
    const $ = cheerio.load(data);
    if ($('[id*="captcha"],iframe[src*="captcha"]').length ||
        /verify to continue|log in to watch|security check/i.test($('title').text())) throw Error('Blocked page');
    const text = $('script#SIGI_STATE').text();
    const raw = text ? JSON.parse(text) : null;
    const state = raw?.LiveRoom;
    if (state?.needLogin || state?.showLiveGate || state?.isAgeGateRoom) unavailable();
    // Only a recognizable TikTok shell is a candidate for rendering.
    if (!state?.liveRoomUserInfo && (state || $('script#__UNIVERSAL_DATA_FOR_REHYDRATION__').length)) return null;
    if (!state) throw Error('Missing room state');
    return raw;
}

async function readLive({ handle }, proxyUrl, launcher = chromium) {
    if (!validHandle(handle)) throw Error('Invalid handle');
    const target = 'https://www.tiktok.com/@' + handle + '/live';
    const proxy = new URL(proxyUrl);
    let browser, timer;
    async function visit() {
        const page = await browser.newPage({ locale: 'en-US', serviceWorkers: 'block', acceptDownloads: false });
        await page.route('**/*', route => {
            const req = route.request();
            if (['image', 'font', 'media'].includes(req.resourceType()) ||
                (req.isNavigationRequest() && req.frame() === page.mainFrame() &&
                    req.url().split(/[?#]/)[0] !== target)) return route.abort();
            return route.continue();
        });
        const doc = await page.goto(target, { waitUntil: 'commit', timeout: 9000 });
        if (!doc?.ok()) throw Error('Navigation failed');
        const result = await page.waitForFunction(() => {
            if (document.querySelector('[id*="captcha"],iframe[src*="captcha"]') ||
                /verify to continue|log in to watch|security check/i.test(document.body?.innerText || '')) return 'blocked';
            const text = document.getElementById('SIGI_STATE')?.textContent;
            if (text) return text.length <= 2097152 ? text : 'oversize';
        }, null, { timeout: 9000, polling: 150 });
        const text = await result.jsonValue();
        if (text === 'blocked' || text === 'oversize' || page.url().split(/[?#]/)[0] !== target) {
            throw Error('Unavailable page');
        }
        return JSON.parse(text);
    }
    const start = performance.now();
    try {
        browser = await launcher.launch({ headless: true, timeout: 5000,
            proxy: { server: proxy.origin, username: decodeURIComponent(proxy.username),
                password: decodeURIComponent(proxy.password) } });
        const deadline = new Promise((_, reject) => {
            timer = setTimeout(() => reject(Object.assign(Error('Timeout'), { statusCode: 504 })),
                Math.max(1, 9500 - (performance.now() - start)));
        });
        return await Promise.race([visit(), deadline]);
    } finally {
        clearTimeout(timer);
        await browser?.close().catch(() => {});
    }
}

module.exports = { validHandle, normalize, readLiveHttp, readLive };
