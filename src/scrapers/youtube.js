const axios = require('axios');
const { HttpsProxyAgent } = require('https-proxy-agent');

const origin = 'https://www.youtube.com';
const channelId = /^UC[\w-]{22}$/;
const hosts = new Set(['www.youtube.com', 'youtube.com', 'm.youtube.com']);
const tabs = /\/(?:about|featured|videos|shorts|streams|playlists|community|posts|live)$/;

function handleTarget(value) {
    const name = value.replace(/^@/, '').normalize('NFC');
    if (!/^[\p{L}\p{N}][\p{L}\p{N}\p{M}._·-]{0,29}$/u.test(name) || /[._·-]$/.test(name)) return;
    const length = [...name].length;
    if (/^[\p{Script=Han}\p{Script=Hangul}]+$/u.test(name)) {
        if (length > 10) return;
    } else if (/^[\p{Script=Ethiopic}\p{Script=Hiragana}\p{Script=Katakana}]+$/u.test(name)) {
        if (length < 2 || length > 20) return;
    } else if (length < 3) return;
    return { kind: 'handle', value: '@' + name, path: '/@' + encodeURIComponent(name) };
}

function urlTarget(input) {
    try {
        if (typeof input !== 'string' || !/^https?:\/\//i.test(input) || /[\\\s]/.test(input)) return;
        const url = new URL(input);
        if (!hosts.has(url.hostname) || url.port || url.username || url.password) return;
        const path = decodeURIComponent(url.pathname).replace(/\/$/, '').replace(tabs, '');
        if (path.startsWith('/@')) return handleTarget(path.slice(1));
        const id = path.match(/^\/channel\/(UC[\w-]{22})$/);
        if (id) return { kind: 'channelId', value: id[1], path };
        const alias = path.match(/^\/(user|c)\/([\p{L}\p{N}_][\p{L}\p{M}\p{N}._-]{0,99})$/u);
        if (alias) {
            const canonical = '/' + alias[1] + '/' + encodeURIComponent(alias[2]);
            return { kind: 'url', value: origin + canonical, path: canonical };
        }
    } catch { /* malformed URL or percent encoding */ }
}

function parseTarget(query) {
    let kind = ['channelId', 'handle', 'url', 'q'].find(key => query[key] !== undefined && query[key] !== '');
    if (!kind || typeof query[kind] !== 'string') return;
    const value = query[kind].trim();
    if (!value || value.length > 2048) return;
    if (kind === 'q') kind = /^https?:/i.test(value) ? 'url' : channelId.test(value) ? 'channelId' : 'handle';
    if (kind === 'url') return urlTarget(value);
    if (kind === 'handle') return handleTarget(value);
    if (channelId.test(value)) return { kind, value, path: '/channel/' + value };
}

function text(value) {
    if (typeof value === 'string') return value;
    const str = value?.content ?? value?.simpleText ?? value?.runs?.map(run => run.text).join('');
    return typeof str === 'string' ? str : null;
}

function count(label) {
    const match = label?.trim().match(/^(\d+(?:,\d{3})*(?:\.\d+)?)\s*([KMB])?(?:\s+(?:subscribers?|videos?|views?))?$/i);
    if (!match) return /^no (?:subscribers?|videos?|views?)$/i.test(label) ? 0 : null;
    const scale = { K: 1e3, M: 1e6, B: 1e9 }[match[2]?.toUpperCase()] || 1;
    const n = Math.round(Number(match[1].replaceAll(',', '')) * scale);
    return Number.isSafeInteger(n) ? n : null;
}

function linkUrl(raw) {
    if (typeof raw !== 'string' || !/^(?:https?:\/\/|\/redirect\?)/i.test(raw)) return;
    try {
        let url = new URL(raw, origin);
        if (hosts.has(url.hostname) && url.pathname === '/redirect') url = new URL(url.searchParams.get('q'));
        if (/^https?:$/.test(url.protocol) && !url.username && !url.password) return url.href;
    } catch { /* Ignore invalid links. Never fetch profile links. */ }
}

function externalLink(item) {
    if (typeof item === 'string') return linkUrl(item);
    const link = item?.channelExternalLinkViewModel?.link;
    return linkUrl(link?.commandRuns?.[0]?.onTap?.innertubeCommand?.urlEndpoint?.url ??
        item?.navigationEndpoint?.urlEndpoint?.url ?? link?.content);
}

function normalizeChannel(raw, target) {
    const id = raw.channelId;
    const canonical = urlTarget(raw.channel);
    const handle = raw.handle ? handleTarget(raw.handle) : canonical?.kind === 'handle' ? canonical : null;
    const sources = (raw.avatar?.image?.sources || []).flatMap(({ url, width, height }) => {
        const src = linkUrl(url);
        return src ? [{ url: src, width: Number.isInteger(width) ? width : undefined,
            height: Number.isInteger(height) ? height : undefined }] : [];
    });
    const avatar = { image: { sources } };
    const circular = raw.avatar?.image?.processor?.borderImageProcessor?.circular;
    if (typeof circular === 'boolean') avatar.image.processor = { borderImageProcessor: { circular } };
    const size = raw.avatar?.avatarImageSize;
    if (typeof size === 'string' && /^AVATAR_SIZE_[A-Z0-9_]+$/.test(size)) avatar.avatarImageSize = size;
    const sameHandle = value => handle?.value.toLowerCase() === value.toLowerCase();
    if (typeof id !== 'string' || !channelId.test(id) || !text(raw.name)?.trim() || !sources.length ||
        (canonical?.kind === 'channelId' && canonical.value !== id) ||
        (canonical?.kind === 'handle' && !sameHandle(canonical.value)) ||
        (target.kind === 'channelId' && target.value !== id) ||
        (target.kind === 'handle' && !sameHandle(target.value)) ||
        (target.kind === 'url' && ![raw.channel, ...(raw.ownerUrls || [])].some(url => urlTarget(url)?.path === target.path))) {
        throw Error('Invalid channel identity or profile');
    }
    const stats = {};
    for (const key of ['subscriberCount', 'videoCount', 'viewCount']) {
        const label = text(raw[key + 'Text']);
        stats[key + 'Text'] = label;
        stats[key] = Number.isSafeInteger(raw[key]) && raw[key] >= 0 ? raw[key] : count(label);
    }
    if (stats.subscriberCount === null && stats.videoCount === null) throw Error('Incomplete channel stats');
    const links = [...new Set((raw.links || []).map(externalLink).filter(Boolean))];
    const social = (key, domain) => linkUrl(raw[key]) || links.find(url => domain.test(new URL(url).hostname)) || null;
    const store = social('store', /^(store|shop|merch)\.|\.(store|shop)$/i);
    return {
        channelId: id, channel: origin + (handle?.path || '/channel/' + id), handle: handle?.value ?? null,
        name: text(raw.name), avatar, description: text(raw.description), ...stats,
        joinedDateText: text(raw.joinedDateText), country: text(raw.country),
        tags: Array.isArray(raw.tags) ? raw.tags.filter(t => typeof t === 'string').join(', ') : text(raw.tags),
        email: typeof raw.email === 'string' && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(raw.email) ? raw.email : null,
        links, store, merch: linkUrl(raw.merch) || store, twitter: social('twitter', /(^|\.)(twitter|x)\.com$/),
        instagram: social('instagram', /(^|\.)instagram\.com$/), tiktok: social('tiktok', /(^|\.)tiktok\.com$/),
        snap: social('snap', /(^|\.)snapchat\.com$/), paypal: social('paypal', /(^|\.)paypal\.(me|com)$/)
    };
}

// Only search channel-level header and About structures. Home tab videos have
// their own view counts, links and continuation tokens.
function find(node, key, depth = 0) {
    if (!node || typeof node !== 'object' || depth > 30) return;
    if (node[key]) return node[key];
    for (const child of Object.values(node)) {
        const match = find(child, key, depth + 1);
        if (match) return match;
    }
}

function parseDocument(html) {
    if (typeof html !== 'string' || /<title[^>]*>\s*(?:before you continue|sign in|unusual traffic|sorry|challenge)/i.test(html)) {
        throw Error('Channel document unavailable');
    }
    const assignment = /(?:\b(?:var\s+)?ytInitialData|window\[['"]ytInitialData['"]\])\s*=\s*(?=\{)/.exec(html);
    if (!assignment) throw Error('Missing channel data');
    const start = assignment.index + assignment[0].length;
    const end = html.indexOf('</script>', start);
    const data = JSON.parse(html.slice(start, end < 0 ? undefined : end).trim().replace(/;$/, ''));
    const error = data.alerts?.find(a => a.alertRenderer?.type === 'ERROR')?.alertRenderer;
    if (error || !data.metadata?.channelMetadataRenderer) {
        const missing = /(?:channel (?:does not exist|is not available|has been terminated)|page isn.t available)/i.test(text(error?.text));
        throw Object.assign(Error('Channel unavailable'), { statusCode: missing ? 404 : 502 });
    }
    return data;
}

function fromPage(data, about = {}) {
    const meta = data.metadata.channelMetadataRenderer;
    const old = data.header?.c4TabbedHeaderRenderer;
    const header = data.header?.pageHeaderRenderer?.content?.pageHeaderViewModel;
    const rows = header?.metadata?.contentMetadataViewModel?.metadataRows || [];
    const parts = rows.flatMap(row => row.metadataParts?.map(p => text(p.text)) || []).filter(Boolean);
    if ([old?.channelId, about.channelId, data.microformat?.microformatDataRenderer?.externalId]
        .some(id => id && id !== meta.externalId)) throw Error('Channel ID mismatch');
    const avatar = header?.image?.decoratedAvatarViewModel?.avatar?.avatarViewModel;
    return {
        channelId: meta.externalId, channel: meta.vanityChannelUrl || meta.channelUrl, ownerUrls: meta.ownerUrls,
        handle: parts.find(p => p.startsWith('@')) || text(old?.channelHandleText),
        name: meta.title, avatar: avatar?.image?.sources?.length ? avatar : {
            image: { sources: meta.avatar?.thumbnails || old?.avatar?.thumbnails }
        },
        description: meta.description ?? about.description, tags: meta.keywords,
        subscriberCountText: about.subscriberCountText || parts.find(p => /\bsubscribers?$/i.test(p)) || old?.subscriberCountText,
        videoCountText: about.videoCountText || parts.find(p => /\bvideos?$/i.test(p)) || old?.videosCountText,
        viewCountText: about.viewCountText, country: about.country, joinedDateText: about.joinedDateText,
        links: about.links || about.primaryLinks || find(header?.attribution, 'links')
    };
}

const agents = new Map();
function publicOptions(proxy) {
    if (!proxy) throw Error('Proxy unavailable');
    if (!agents.has(proxy)) agents.set(proxy, new HttpsProxyAgent(proxy, { keepAlive: true, maxFreeSockets: 4 }));
    return {
        httpsAgent: agents.get(proxy), proxy: false, maxRedirects: 0,
        signal: AbortSignal.timeout(12000), maxContentLength: 4 * 1024 * 1024,
        headers: { 'Accept-Language': 'en-US,en;q=0.9',
            'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36' }
    };
}

async function readChannelPage(target, proxy) {
    const options = publicOptions(proxy);
    const page = input => axios.get(origin + input.path + '?hl=en', {
        ...options, responseType: 'text', validateStatus: status => [200, 301, 302, 307, 308].includes(status)
    });
    let response = await page(target);
    const original = target;
    if (response.status !== 200) {
        const redirect = urlTarget(new URL(response.headers.location, origin).href);
        if (!redirect || redirect.kind === 'url' || redirect.path === target.path) throw Error('Invalid redirect');
        target = redirect;
        response = await page(target);
    }
    if (response.status !== 200 || !response.headers['content-type']?.includes('text/html')) throw Error('Invalid channel page');
    const html = response.data;
    const data = parseDocument(html);
    let about = find(data.header, 'aboutChannelViewModel') || find(data.contents, 'channelAboutFullMetadataRenderer');
    const continuation = find(data.header, 'continuationItemRenderer')?.continuationEndpoint?.continuationCommand?.token;
    if (!about && continuation) {
        const version = html.match(/"INNERTUBE_CLIENT_VERSION"\s*:\s*"([\d.]+)"/)?.[1];
        if (!version || typeof continuation !== 'string' || continuation.length > 8192) throw Error('Invalid About metadata');
        const result = await axios.post(origin + '/youtubei/v1/browse?prettyPrint=false', {
            context: { client: { clientName: 'WEB', clientVersion: version, hl: 'en' } }, continuation
        }, { ...options, maxContentLength: 1024 * 1024, validateStatus: status => status === 200 || status === 404 });
        // Only the channel page can confirm a missing channel. An expired
        // About request is an extraction failure and can use the next proxy.
        if (result.status === 404) throw Error('About unavailable');
        about = find(result.data.onResponseReceivedEndpoints ?? result.data.onResponseReceivedActions, 'aboutChannelViewModel');
        if (!about) throw Error('Missing About data');
    }
    const raw = fromPage(data, about);
    if (original !== target) {
        // A legacy URL can be absent from ownerUrls after a rename. Confirm the
        // destination identity before accepting YouTube's own redirect.
        normalizeChannel(raw, target);
        if (original.kind === 'url') raw.ownerUrls = [original.value];
    }
    return raw;
}

module.exports = { parseTarget, parseDocument, fromPage, normalizeChannel, readChannelPage,
    publicOptions, find, text, count };


