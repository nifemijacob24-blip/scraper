const axios = require('axios');
const cheerio = require('cheerio');
const { agentFor } = require('../services/instagram-basic-profile');

const count = n => Number.isSafeInteger(n) && n >= 0 ? n : null;
const string = s => typeof s === 'string' ? s : '';

// All sources must describe the requested community. Only copy public fields.
function publicFields(name, d) {
    const created = typeof d.created_at === 'string' ? Date.parse(d.created_at) : NaN;
    if (string(d.display_name).toLowerCase() !== name.toLowerCase() ||
        !/^t5_[a-z0-9]+$/i.test(string(d.subreddit_id)) ||
        count(d.subscribers) === null || !(created > 0) || typeof d.rules !== 'string') {
        throw Error('Incomplete subreddit');
    }
    return {
        subreddit_id: d.subreddit_id, display_name: d.display_name, subscribers: d.subscribers,
        weekly_active_users: count(d.weekly_active_users), weekly_contributions: count(d.weekly_contributions),
        description: string(d.description), rules: d.rules,
        icon_img: string(d.icon_img) || null, header_img: string(d.header_img) || null,
        advertiser_category: string(d.advertiser_category),
        created_at: new Date(created).toISOString(), submit_text: string(d.submit_text)
    };
}

function normalizeManaged(name, raw) {
    if (raw?.success !== true || raw.error) throw Error('Invalid response');
    return publicFields(name, raw);
}

// A community can publish a guidelines link instead of inline rules.
// Only accept links back to the same community, never links from posts.
function guidanceLink(name, title, href) {
    if (!/^(?:(?:community|subreddit|posting)\s+)?(?:rules|guidelines)$/i.test(title) ||
        typeof href !== 'string' || !URL.canParse(href, 'https://www.reddit.com')) return;
    const url = new URL(href, 'https://www.reddit.com');
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.port ||
        !['www.reddit.com', 'reddit.com', 'old.reddit.com'].includes(url.hostname) ||
        !url.pathname.toLowerCase().startsWith('/r/' + name.toLowerCase() + '/')) return;
    return '[' + title + '](https://www.reddit.com' + url.pathname + ')';
}

function pageRules($, container, name) {
    const headings = container.find('h1,h2,h3,h4,strong').filter((_, el) =>
        /^(?:(?:community|subreddit)\s+)?rules:?$/i.test($(el).text().trim())
    );
    const list = headings.first().closest('h1,h2,h3,h4,p').next('ol,ul');
    const titles = list.children('li').toArray().map(el => $(el).text().trim()).filter(Boolean);
    if (titles.length) return titles.join(' | ');
    for (const link of container.find('a[href]')) {
        const guidance = guidanceLink(name, $(link).text().trim(), $(link).attr('href'));
        if (guidance) return guidance;
    }
    throw Error('Incomplete rules');
}

function sidebarGuidance(name, markdown) {
    const lines = string(markdown).split(/\r?\n/);
    for (const line of lines) {
        const link = /\[([^\]]{1,48})\]\(([^)\s]{1,512})\)/.exec(line);
        const guidance = link && guidanceLink(name, link[1], link[2]);
        if (guidance) return guidance;
    }
    const heading = lines.findIndex(line => line.length <= 100 &&
        /^(?:#{1,6}|\*\*)\s*(?:(?:community|subreddit|posting)\s+)?(?:rules|guidelines):?(?:\*\*)?\s*$/i.test(line));
    if (heading < 0) return;
    const section = [];
    for (const line of lines.slice(heading + 1)) {
        if (/^(?:#{1,6}\s|[-*_]{3,}\s*$)/.test(line)) break;
        section.push(line);
    }
    return section.join('\n').trim();
}

// The directory is a dated snapshot. Don't join its much older, separately
// collected rules dataset or substitute its post statistics for weekly counts.
function snapshot(name, payload, now, maxAgeMs) {
    if (!Array.isArray(payload?.data) || payload.error) throw Error('Invalid directory response');
    if (!payload.data.length) return;
    const d = payload.data[0];
    if (payload.data.length !== 1 || string(d?.display_name).toLowerCase() !== name.toLowerCase() ||
        d.name !== 't5_' + string(d.id)) throw Error('Mismatched directory response');
    if (d.subreddit_type !== 'public' || d.quarantine !== false || d.over18 !== false) return;
    const time = d.retrieved_on * 1000;
    if (!Number.isSafeInteger(d.retrieved_on) || time > now || !Number.isFinite(maxAgeMs) ||
        now - time > maxAgeMs || !Number.isFinite(d.created_utc) || d.created_utc > d.retrieved_on) return;
    const rules = sidebarGuidance(name, d.description);
    if (!rules) return;
    const data = publicFields(name, {
        ...d, subreddit_id: d.name, rules,
        description: string(d.public_description) || string(d.description),
        icon_img: string(d.icon_img) || string(d.community_icon),
        header_img: string(d.header_img) || string(d.banner_background_image) || string(d.banner_img),
        created_at: new Date(d.created_utc * 1000).toISOString()
    });
    return { data, time };
}

async function readDirectory(name, proxy) {
    const { data } = await axios.get('https://arctic-shift.photon-reddit.com/api/subreddits/search', {
        params: { subreddit: name }, httpsAgent: agentFor(proxy), proxy: false,
        maxRedirects: 0, maxContentLength: 512 * 1024, signal: AbortSignal.timeout(8000)
    });
    return data;
}

function exactCount(value) {
    return /^\d+$/.test(value) ? Number(value) : null;
}

function communityPage(name, html) {
    const $ = cheerio.load(html);
    const header = $('shreddit-subreddit-header').first();
    if (!header.length || /prove your humanity|challenge|access denied|log in to reddit/i.test($('title').text()) ||
        $('shreddit-interstitial, form[action*="captcha"]').length) {
        throw Error('Community page unavailable');
    }
    if (header.attr('subreddit-type') === 'private') throw Object.assign(Error(), { statusCode: 404 });
    const details = $('shreddit-subreddit-sidebar, [data-testid="community-details"]').first();
    const attr = key => header.attr(key) ?? details.attr(key);
    const created = attr('created-timestamp') || attr('created-utc');
    const titles = $('shreddit-subreddit-rules [slot="title"]').toArray()
        .map(el => $(el).text().trim()).filter(Boolean);
    return publicFields(name, {
        display_name: attr('subreddit-name')?.replace(/^r\//i, ''), subreddit_id: attr('subreddit-id'),
        subscribers: exactCount(attr('subscribers')), weekly_active_users: exactCount(attr('weekly-active-users')),
        weekly_contributions: exactCount(attr('weekly-contributions')), description: attr('description'),
        created_at: /^\d{10}$/.test(created) ? new Date(Number(created) * 1000).toISOString() : created,
        icon_img: header.find('img.shreddit-subreddit-icon__icon').first().attr('src') || attr('icon-url'),
        header_img: attr('banner-url'), rules: titles.length ? titles.join(' | ') : pageRules($, details, name)
    });
}

async function readDetails(name, proxy) {
    const { data, headers } = await axios.get('https://www.reddit.com/r/' + encodeURIComponent(name) + '/', {
        httpsAgent: agentFor(proxy), proxy: false, maxRedirects: 0, maxContentLength: 4 * 1024 * 1024,
        headers: { Accept: 'text/html', 'Accept-Language': 'en-US' }, responseType: 'text',
        signal: AbortSignal.timeout(8000)
    });
    if (!headers['content-type']?.includes('text/html')) throw Error('Unexpected document');
    return communityPage(name, data);
}

module.exports = { readDetails, readDirectory, snapshot, communityPage, normalizeManaged, publicFields, pageRules };
