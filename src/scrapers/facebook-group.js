const axios = require('axios');
const cheerio = require('cheerio');
const { agentFor } = require('../services/instagram-basic-profile');

const base = 'https://www.facebook.com/groups/';
const numericId = id => typeof id === 'string' && /^[1-9]\d{0,19}$/.test(id);
const count = n => Number.isSafeInteger(n) && n >= 0;
function groupKey(value) {
    if (typeof value !== 'string') return;
    const match = /^https?:\/\/(?:(?:www|m|web)\.)?facebook\.com\/groups\/([\w.-]+)(?:\/about)?\/?(?:[?#].*)?$/i.exec(value.trim());
    if (!match || !/^\w/.test(match[1]) || (/^\d+$/.test(match[1]) && !numericId(match[1]))) return;
    return match[1].toLowerCase();
}

function info(value) {
    return value && { label: value.label?.text, description: value.description?.text };
}

function staff(value) {
    return value?.edges?.map(({ node }) => ({ id: node.id, name: node.name,
        url: node.url, profile_picture_url: node.profile_picture?.uri }));
}

function parseGroup(html, target) {
    const $ = cheerio.load(html);
    const key = target.group_id || groupKey(target.url);
    const canonical = groupKey($('link[rel="canonical"]').attr('href'));
    if (!key || !canonical || /checkpoint|security check|log into facebook/i.test($('title').text())) {
        throw Error('Missing group page');
    }

    // Facebook splits the About page into multiple fragments. Never merge by name.
    const fragments = [];
    for (const script of $('script[type="application/json"]').toArray()) {
        const source = $(script).text();
        if (!/privacy_info|group_history|group_total_members_info_text|group_rules|group_admin_profiles|group_member_profiles|__isProfile/.test(source)) continue;
        let root;
        try { root = JSON.parse(source); } catch { continue; }
        const stack = [root];
        while (stack.length) {
            const value = stack.pop();
            if (!value || typeof value !== 'object') continue;
            if (numericId(value.id) && (value.id === target.group_id || !target.group_id)) fragments.push(value);
            for (const child of Object.values(value)) if (child && typeof child === 'object') stack.push(child);
        }
    }
    const id = target.group_id || fragments.find(x => groupKey(x.url) === key)?.id;
    if (!id || (canonical !== id && canonical !== key && !fragments.some(x => x.id === id && groupKey(x.url) === canonical))) {
        throw Error('Group identity mismatch');
    }
    const group = {};
    for (const fragment of fragments) {
        if (fragment.id !== id) continue;
        for (const [field, value] of Object.entries(fragment)) {
            if (value != null && field !== '__proto__') group[field] = value;
        }
    }
    const privacy = info(group.privacy_info);
    if (privacy?.label === 'Private') throw Object.assign(Error('Unavailable'), { statusCode: 404 });
    const total = group.group_total_members_info_text;
    const exact = /^(\d{1,3}(?:,\d{3})+|\d+) (?:total )?members?$/i.exec(total);
    const created = group.created_time ?? group.group_history?.create_time;
    const history = group.group_history?.group_history_summary?.text;
    const visibility = info(group.discoverability_info);
    return {
        id, url: group.url || base + key, name: group.name, description: group.description_with_entities?.text,
        privacy, visibility, categories: group.admin_tags, history_summary: history,
        created_at: created ? new Date(created * 1000).toISOString() : null,
        member_count: exact ? Number(exact[1].replaceAll(',', '')) : group.group_member_profiles?.count,
        member_count_text: total, administrator_count: group.group_admin_profiles?.count ?? group.facepile_admin_profiles?.count,
        moderator_count: group.facepile_moderator_profiles?.count,
        administrators: staff(group.facepile_admin_profiles), moderators: staff(group.facepile_moderator_profiles),
        activity: { posts_last_day: group.number_of_posts_in_last_day, posts_last_month: group.number_of_posts_in_last_month,
            new_members_text: group.group_new_members_info_text },
        rules: group.group_rules?.nodes?.map(rule => ({ id: rule.id, title: rule.rule_title,
            description: rule.description ?? rule.description_with_entities?.text })),
        about_info: group.about_info_items?.map(item => {
            const detail = info(item.group?.privacy_info || item.group?.discoverability_info);
            return { type: item.__typename, label: detail?.label || item.title?.text,
                description: detail?.description || item.group?.group_history?.group_history_summary?.text };
        })
    };
}

async function readGroup(target, proxy) {
    const key = target.group_id || groupKey(target.url);
    const { data, headers } = await axios.get(base + key + '/about', {
        httpsAgent: agentFor(proxy), proxy: false, maxRedirects: 0, responseType: 'text',
        signal: AbortSignal.timeout(9400), maxContentLength: 4 * 1024 * 1024,
        headers: { Accept: 'text/html', 'Accept-Language': 'en-US,en;q=0.9' }
    });
    if (!/^text\/html\b/i.test(headers['content-type'])) throw Error('Unexpected document');
    return parseGroup(data, target);
}

function normalize(payload, target, direct = false) {
    const key = groupKey(payload?.url);
    if ((!direct && payload?.success !== true) || payload?.error || !numericId(payload?.id) ||
        (target.group_id ? payload.id !== target.group_id : key !== groupKey(target.url)) ||
        (payload.url != null && (!key || (numericId(key) && key !== payload.id)))) throw Error('Mismatched group');
    if (payload.privacy?.label === 'Private' || payload.visibility?.label === 'Hidden') {
        throw Object.assign(Error('Unavailable'), { statusCode: 404 });
    }
    if (payload.privacy?.label !== 'Public' || typeof payload.name !== 'string' || !payload.name.trim() ||
        !count(payload.member_count) || [payload.administrator_count, payload.moderator_count,
            payload.activity?.posts_last_day, payload.activity?.posts_last_month].some(n => n != null && !count(n))) {
        throw Error('Incomplete group');
    }
    const data = {
        id: payload.id || null,
        url: payload.url || base + payload.id,
        name: payload.name || "",
        description: payload.description || "",
        privacy: payload.privacy ? {
            label: payload.privacy.label || "",
            description: payload.privacy.description || ""
        } : null,
        visibility: payload.visibility ? {
            label: payload.visibility.label || "",
            description: payload.visibility.description || ""
        } : null,
        categories: Array.isArray(payload.categories)
            ? payload.categories.map(c => ({ id: c.id, name: c.name }))
            : [],
        created_at: payload.created_at || null,
        history_summary: payload.history_summary || "",
        stats: {
            member_count: payload.member_count ?? null,
            member_count_text: payload.member_count_text || "",
            administrator_count: payload.administrator_count ?? null,
            moderator_count: payload.moderator_count ?? null
        },
        activity: payload.activity ? {
            posts_last_day: payload.activity.posts_last_day ?? null,
            posts_last_month: payload.activity.posts_last_month ?? null,
            new_members_text: payload.activity.new_members_text || ""
        } : null,
        staff: {
            administrators: Array.isArray(payload.administrators) ? payload.administrators.map(admin => ({
                id: admin.id || "",
                name: admin.name || "",
                url: admin.url || "",
                profile_picture_url: admin.profile_picture_url || null
            })) : [],
            moderators: Array.isArray(payload.moderators) ? payload.moderators.map(mod => ({
                id: mod.id || "",
                name: mod.name || "",
                url: mod.url || "",
                profile_picture_url: mod.profile_picture_url || null
            })) : []
        },
        rules: Array.isArray(payload.rules) ? payload.rules.map(rule => ({
            id: rule.id || "",
            title: rule.title || "",
            description: rule.description || ""
        })) : [],
        about_info: Array.isArray(payload.about_info) ? payload.about_info.map(info => ({
            type: info.type || "",
            label: info.label || "",
            description: info.description || ""
        })) : []
    };
    return { data, cached: !direct && (payload.cached === true || payload.cached_at != null),
        credits_charged: direct ? 1 : payload.credits_charged };
}

module.exports = { groupKey, parseGroup, readGroup, normalize };
