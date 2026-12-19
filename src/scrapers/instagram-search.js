const cheerio = require('cheerio');
const { documentResults, validHandle } = require('./instagram-basic-browser');
const { parseHandle } = require('./instagram-full-profile');

function searchQuery(input) {
    if (typeof input !== 'string' || /[\x00-\x1f\x7f]/.test(input)) return;
    const query = input.trim();
    if (!query) return;
    // Remove tracking parameters before sharing or forwarding a profile URL.
    const handle = /^(?:https?:\/\/)?(?:www\.|m\.)?instagram\.com\//i.test(query) && parseHandle(query);
    return handle ? { query: 'https://www.instagram.com/' + handle + '/', handle } : { query };
}

function createSearchParser(handle) {
    return { fromHtml(html) {
        for (const result of documentResults(cheerio.load(html))) {
            const profile = result.data?.xig_user_by_username;
            if (result.errors?.length || profile?.is_private !== false ||
                !validHandle(profile.username) || profile.username.toLowerCase() !== handle ||
                !/^[1-9]\d{0,19}$/.test(profile.pk) ||
                (typeof profile.pk !== 'string' && !Number.isSafeInteger(profile.pk))) continue;
            return { user: {
                position: 0, id: String(profile.pk), username: profile.username,
                full_name: profile.full_name ?? null, is_verified: profile.is_verified ?? null,
                profile_pic_url: profile.profile_pic_url ?? null, url: 'https://www.instagram.com/' + handle + '/'
            } };
        }
    } };
}

function searchData(payload, query) {
    const source = payload?.data ?? payload;
    const groups = ['users', 'hashtags', 'places', 'keywords'];
    if (payload?.success !== true || payload.error || !source || source.error || source.success === false ||
        (source.query != null && source.query !== query) ||
        !groups.some(key => Array.isArray(source[key])) ||
        groups.some(key => source[key] !== undefined && !Array.isArray(source[key]))) {
        throw Error('Invalid search response');
    }
    const data = { query };
    for (const key of groups) {
        const rows = source[key] ?? [];
        for (const row of rows) {
            const item = row?.user ?? row;
            if (key === 'users' ? !validHandle(item?.username) :
                key === 'keywords' ? !(typeof row === 'string' || row?.keyword || row?.name) :
                key === 'hashtags' ? !(row?.hashtag?.name || row?.name) :
                !(row?.place?.location?.name || row?.name || row?.title)) throw Error('Invalid search entry');
        }
        data[key] = rows;
    }
    if (!groups.some(key => data[key].length) &&
        (!['users', 'hashtags', 'places'].every(key => Array.isArray(source[key])) ||
        source.message || payload.message || source.more_available)) throw Error('Incomplete search response');
    data.rank_token = typeof source.rank_token === 'string' ? source.rank_token : null;
    return data;
}

module.exports = { searchQuery, createSearchParser, searchData };
