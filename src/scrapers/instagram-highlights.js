const cheerio = require('cheerio');
const { documentResults } = require('./instagram-basic-browser');

function validId(value) {
    return (typeof value === 'string' || Number.isSafeInteger(value)) && /^[1-9]\d{0,19}$/.test(value);
}

function validHighlights(items, handle, userId) {
    if (!Array.isArray(items)) return false;
    const ids = new Set();
    let ownerId = userId;
    let username = handle;
    for (const item of items) {
        const owner = item?.owner;
        if (!validId(item?.id) || ids.has(String(item.id)) || typeof item.title !== 'string' ||
            !validId(owner?.id) || typeof owner.username !== 'string' || !owner.username ||
            !item.cover_media_cropped_thumbnail?.url?.startsWith('https://')) return false;
        ownerId ??= String(owner.id);
        username ??= owner.username.toLowerCase();
        if (String(owner.id) !== ownerId || owner.username.toLowerCase() !== username) return false;
        ids.add(String(item.id));
    }
    return true;
}

function createHighlightsParser(handle, userId) {
    function fromHtml(html) {
        for (const result of documentResults(cheerio.load(html))) {
            const user = result.data?.xig_user_by_username;
            const list = user?.lox_highlights_connection;
            if (result.errors?.length || user?.is_private !== false || !validId(user.pk) ||
                user.username?.toLowerCase() !== handle || (userId && String(user.pk) !== userId) ||
                !Array.isArray(list?.edges) || list.page_info?.has_next_page !== false) continue;
            const owner = { __typename: 'GraphUser', id: String(user.pk),
                username: user.username, profile_pic_url: user.profile_pic_url };
            const highlights = list.edges.map(edge => {
                const node = edge?.node;
                if (node?.owner_username?.toLowerCase() !== handle || !validId(node.id)) return null;
                const url = node.cover_media_cropped_thumbnail_url;
                return { __typename: 'GraphHighlightReel', id: String(node.id), title: node.title,
                    cover_media: { thumbnail_src: url }, cover_media_cropped_thumbnail: { url }, owner };
            });
            if (validHighlights(highlights, handle, userId)) return { user: owner, highlights };
        }
    }
    return { fromHtml };
}

module.exports = { createHighlightsParser, validHighlights };
