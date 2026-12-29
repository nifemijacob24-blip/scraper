const cheerio = require('cheerio');
const { results, documentFor, checkProfile, count, validate, result } = require('./facebook-public');

function parseProfile(html, target) {
    let header, page, intro;
    for (const { data } of results(html)) {
        const user = data.user;
        if (user?.profile_header_renderer?.user) header = user.profile_header_renderer.user;
        if (user?.delegate_page?.category_name) page = user;
        if (data.profile_tile_sections?.edges?.some(e => e.node?.profile_tile_section_type === 'INTRO')) intro = data;
    }
    checkProfile(header, target);
    const $ = cheerio.load(html.slice(0, html.indexOf('</head>') + 7));
    const description = $('meta[name="description"],meta[property="og:description"]').first().attr('content') || '';
    const social = header.profile_social_context?.content?.map(c => c.text?.text).join(' ') || '';
    function metric(label) {
        const match = (description + ' ' + social).match(new RegExp('([\\d,.]+)\\s*([KMB]?)\\s+' + label + '\\b', 'i'));
        if (!match) return null;
        const factor = { K: 1e3, M: 1e6, B: 1e9 }[match[2].toUpperCase()] || 1;
        return Math.round(Number(match[1].replace(/,/g, '')) * factor);
    }
    const raw = { id: header.id, name: header.name, url: header.url, description,
        likeCount: metric('likes'), followerCount: metric('followers'), talkingAboutCount: metric('talking about'),
        profilePic: header.profilePicLarge?.uri || header.profile_picture_for_sticky_bar?.uri,
        coverPhoto: header.cover_photo, category: page?.id === header.id ? page.delegate_page.category_name : null };
    if (intro?.id === header.id) {
        const section = intro.profile_tile_sections.edges.find(e => e.node.profile_tile_section_type === 'INTRO');
        for (const view of section.node.profile_tile_views?.nodes || []) {
            for (const item of view.view_style_renderer?.view?.profile_tile_items?.nodes || []) {
                const renderer = item.node?.timeline_context_item?.renderer;
                const text = renderer?.context_item?.title?.text;
                if (!text) continue;
                if (renderer.__typename === 'AddressContextItemRenderer') raw.address = text;
                if (renderer.__typename === 'WebsiteContextItemRenderer') raw.website = text;
                if (renderer.__typename === 'RatingContextItemRenderer') raw.rating = text;
                if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(text)) raw.email = text;
                if (/^\+?[\d ()-]{8,24}$/.test(text)) raw.phone = text;
                if (/^\${1,4}$/.test(text)) raw.priceRange = text;
            }
        }
    }
    return raw;
}

async function readProfile(target, proxy) {
    return parseProfile(await documentFor(target.url + '/', proxy), target);
}

function normalize(raw, target, direct = false) {
    validate(raw, direct);
    checkProfile(raw, target);
    const counts = [raw.likeCount, raw.followerCount, raw.talkingAboutCount];
    if (!counts.some(count) || counts.some(n => n != null && !count(n))) throw Error('Missing profile metrics');
    const data = { handle: target.url.split('/').pop(), url: target.url, name: raw.name,
        intro: raw.description || raw.pageIntro || raw.bio || raw.intro || null, category: raw.category || null,
        likes: raw.likeCount ?? null, followers: raw.followerCount ?? null, talking_about: raw.talkingAboutCount ?? null,
        images: { profile_pic: raw.profilePic || raw.profilePicLarge || raw.profilePicture?.uri || raw.profilePictureUrl || null,
            cover_photo: raw.coverPhoto?.photo?.image?.uri || null } };
    const optional = { contact: { address: raw.address, phone: raw.phone, email: raw.email, website: raw.website },
        stats: { price_range: raw.priceRange, rating: raw.rating } };
    for (const [key, fields] of Object.entries(optional)) {
        const entries = Object.entries(fields).filter(([, v]) => typeof v === 'string' && v);
        if (entries.length) data[key] = Object.fromEntries(entries);
    }
    return result(raw, data, direct);
}

module.exports = { parseProfile, readProfile, normalize };
