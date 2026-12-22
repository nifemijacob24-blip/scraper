const axios = require('axios');
const cheerio = require('cheerio');
const { agentFor } = require('../services/instagram-basic-profile');

const count = n => Number.isSafeInteger(n) && n >= 0 ? n : null;
const string = s => typeof s === 'string' ? s : '';

// All sources must describe the requested community. Only copy public fields.
function publicFields(name, d) {
    const created = typeof d.created_at === 'string' ? Date.parse(d.created_at) : NaN;
    // Reddit sometimes publishes weekly metrics instead of a subscriber total.
    // Require both metrics in that case. Never turn one into the other.
    const weeklyOnly = d.subscribers === null && count(d.weekly_active_users) !== null &&
        count(d.weekly_contributions) !== null;
    if (string(d.display_name).toLowerCase() !== name.toLowerCase() ||
        !/^t5_[a-z0-9]+$/i.test(string(d.subreddit_id)) ||
        (!weeklyOnly && count(d.subscribers) === null) || !(created > 0) || created > Date.now() ||
        typeof d.rules !== 'string') {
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
    if (raw.subreddit_type === 'private' || raw.quarantine === true) {
        throw Object.assign(Error('Community unavailable'), { statusCode: 404 });
    }
    return publicFields(name, raw);
}

function communityFields(name, d, rules) {
    if (!Number.isFinite(d.created_utc) || d.created_utc <= 0) throw Error('Missing creation date');
    return publicFields(name, {
        ...d, subreddit_id: d.name, rules,
        description: string(d.public_description) || string(d.description),
        icon_img: string(d.icon_img) || string(d.community_icon),
        header_img: string(d.header_img) || string(d.banner_background_image) || string(d.banner_img),
        created_at: new Date(d.created_utc * 1000).toISOString()
    });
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

function sidebarGuidance(name, markdown, linkOnly = false) {
    const lines = string(markdown).split(/\r?\n/);
    for (const line of lines) {
        const link = /\[([^\]]{1,48})\]\(([^)\s]{1,512})\)/.exec(line);
        const guidance = link && guidanceLink(name, link[1], link[2]);
        if (guidance) return guidance;
    }
    if (linkOnly) return;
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
function directoryIdentity(name, payload, now) {
    if (!Array.isArray(payload?.data) || payload.error) throw Error('Invalid directory response');
    if (!payload.data.length) return;
    const d = payload.data[0];
    if (payload.data.length !== 1 || string(d?.display_name).toLowerCase() !== name.toLowerCase() ||
        d.name !== 't5_' + string(d.id)) throw Error('Mismatched directory response');
    if (d.subreddit_type !== 'public' || d.quarantine !== false || d.over18 !== false) return;
    if (!Number.isSafeInteger(d.retrieved_on) || d.retrieved_on * 1000 > now ||
        !Number.isFinite(d.created_utc) || d.created_utc <= 0 || d.created_utc > d.retrieved_on) return;
    return d;
}

function snapshot(name, payload, now, maxAgeMs) {
    const d = directoryIdentity(name, payload, now);
    if (!d || !Number.isFinite(maxAgeMs)) return;
    const time = d.retrieved_on * 1000;
    if (now - time > maxAgeMs) return;
    const rules = sidebarGuidance(name, d.description);
    if (!rules) return;
    return { data: communityFields(name, d, rules), time };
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
    const $ = typeof html === 'string' ? cheerio.load(html) : html;
    const header = $('shreddit-subreddit-header').first();
    if (!header.length || /prove your humanity|challenge|access denied|log in to reddit/i.test($('title').text()) ||
        $('shreddit-interstitial, form[action*="captcha"]').length) {
        throw Error('Community page unavailable');
    }
    const details = $('shreddit-subreddit-sidebar, [data-testid="community-details"]').first();
    const attr = key => header.attr(key) ?? details.attr(key);
    for (const node of [header, details]) {
        const display = node.attr('subreddit-name')?.replace(/^r\//i, '');
        if ((display && display.toLowerCase() !== name.toLowerCase()) ||
            (node.attr('subreddit-id') && node.attr('subreddit-id') !== attr('subreddit-id'))) {
            throw Error('Mismatched community');
        }
    }
    if (attr('subreddit-type') === 'private' || attr('quarantined') === 'true') {
        throw Object.assign(Error('Community unavailable'), { statusCode: 404 });
    }
    if (attr('subscribers') != null && exactCount(attr('subscribers')) === null) throw Error('Invalid count');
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

// Only use the community sidebar for counts and rules. Posts and the
// "users here now" counter describe different things.
function sidebar(name, html) {
    const $ = typeof html === 'string' ? cheerio.load(html) : html;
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

// Null means this community page needs rendering. Block pages and unrelated
// documents must not occupy the one shared browser slot on B1.
async function readPublicPage(name, proxy) {
    if (!/^[a-z0-9_]{2,21}$/i.test(name)) throw Error('Invalid community');
    const { data, headers } = await axios.get('https://www.reddit.com/r/' + name + '/', {
        httpsAgent: agentFor(proxy), proxy: false, maxRedirects: 0, maxContentLength: 4 * 1024 * 1024,
        headers: { Accept: 'text/html', 'Accept-Language': 'en-US' }, responseType: 'text',
        signal: AbortSignal.timeout(8000)
    });
    if (typeof data !== 'string' || !headers['content-type']?.includes('text/html')) {
        throw Error('Unexpected community document');
    }
    const $ = cheerio.load(data);
    if (/prove your humanity|challenge|access denied|log in to reddit|request blocked/i.test($('title').text()) ||
        $('form[action*="captcha"], form[action*="challenge"]').length ||
        ($('form').length && /challenge/i.test(data) && !$('shreddit-app, shreddit-subreddit-header, .side .titlebox').length)) {
        throw Object.assign(Error('Community page blocked'), { statusCode: 403 });
    }
    if ($('#private-subreddit, shreddit-subreddit-header[subreddit-type="private"]').length) {
        throw Object.assign(Error('Community unavailable'), { statusCode: 404 });
    }
    if ($('shreddit-interstitial, .interstitial').length) throw Error('Community page unavailable');
    if ($('.side .titlebox').length) return sidebar(name, $);
    const header = $('shreddit-subreddit-header').first();
    const display = header.attr('subreddit-name')?.replace(/^r\//i, '');
    if (display && display.toLowerCase() !== name.toLowerCase()) throw Error('Mismatched community');
    if (header.length) {
        try { return communityPage(name, $); }
        catch (error) {
            if (error.statusCode === 404 || !$('script[src]').length) throw error;
        }
    }
    if ($('shreddit-app, shreddit-subreddit-header').length && $('script[src]').length) return null;
    throw Error('Missing community page');
}

module.exports = { sidebar, sidebarGuidance, readPublicPage, readDirectory, directoryIdentity, snapshot, communityPage, normalizeManaged, publicFields };
