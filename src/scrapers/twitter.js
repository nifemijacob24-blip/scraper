const axios = require('axios');
const { agentFor } = require('../services/instagram-basic-profile');

const validId = value => typeof value === 'string' && /^[1-9]\d{0,19}$/.test(value);
const count = value => Number.isSafeInteger(value) && value >= 0;
const same = (a, b) => typeof a === 'string' && a.toLowerCase() === b.toLowerCase();
const select = (value, fields) => Object.fromEntries(fields.split(/\s+/).filter(k => k && Object.hasOwn(value, k))
    .map(k => [k, value[k]]));

function parseTimeline(html) {
    const source = html.match(/<script\b[^>]*\bid="__NEXT_DATA__"[^>]*>([\s\S]*?)<\/script>/i)?.[1];
    if (!source) throw Error('Missing timeline');
    const entries = JSON.parse(source).props?.pageProps?.timeline?.entries;
    if (!Array.isArray(entries) || !entries.length || entries.length > 100) throw Error('Missing public entries');
    return entries.map(entry => entry.content?.tweet);
}

async function readTimeline(target, proxy) {
    const account = target.handle || target.author;
    if (!/^[a-zA-Z0-9_]{1,15}$/.test(account || '')) throw Error('Invalid account');
    const { data } = await axios.get('https://syndication.twitter.com/srv/timeline-profile/screen-name/' + account, {
        httpsAgent: agentFor(proxy), proxy: false, maxRedirects: 0, responseType: 'text',
        maxContentLength: 6 * 1024 * 1024, signal: AbortSignal.timeout(9400),
        headers: { Accept: 'text/html,application/json', 'Accept-Language': 'en-US,en;q=0.9' }
    });
    return parseTimeline(data);
}

const profileFields = '__typename id rest_id affiliates_highlighted_label avatar business_account core ' +
    'creator_subscriptions_count dm_permissions has_graduated_access has_hidden_subscriptions_on_profile ' +
    'highlights_info is_blue_verified is_profile_translatable legacy legacy_extended_profile location ' +
    'media_permissions parody_commentary_fan_label privacy profile_image_shape relationship_perspectives ' +
    'super_follow_eligible super_followed_by super_following tipjar_settings user_seed_tweet_count verification verification_info';
const tweetFields = '__typename rest_id core edit_control grok_analysis_button grok_annotations is_translatable ' +
    'legacy source unmention_data views card quoted_status_result note_tweet community_results article ' +
    'birdwatch_pivot limitedActionResults tweetDisplayType quick_promote_eligibility';

function publicUser(user, expected) {
    if (!validId(user?.id_str) || !same(user.screen_name, expected) ||
        typeof user.name !== 'string' || !user.name.trim()) throw Error('Wrong account');
    if (user.protected === true) throw Object.assign(Error('Unavailable'), { statusCode: 404 });
    const legacy = select(user, 'created_at default_profile default_profile_image description entities fast_followers_count ' +
        'favourites_count followers_count friends_count has_custom_timelines is_translator listed_count location media_count ' +
        'name normal_followers_count profile_banner_url profile_image_url_https protected screen_name statuses_count ' +
        'translator_type url verified verified_type withheld_in_countries');
    return { __typename: 'User', rest_id: user.id_str, legacy, is_blue_verified: user.is_blue_verified,
        core: { name: user.name, screen_name: user.screen_name, created_at: user.created_at },
        avatar: { image_url: user.profile_image_url_https }, privacy: { protected: user.protected } };
}

function publicTweet(tweet, handle, trim) {
    const user = publicUser(tweet?.user, handle);
    const legacy = select(tweet, 'bookmark_count bookmarked conversation_id_str created_at display_text_range entities ' +
        'extended_entities favorite_count favorited full_text id_str in_reply_to_screen_name in_reply_to_status_id_str ' +
        'in_reply_to_user_id_str is_quote_status lang possibly_sensitive quote_count quoted_status_id_str ' +
        'quoted_status_permalink reply_count retweet_count retweeted');
    legacy.user_id_str = user.rest_id;
    const data = { rest_id: tweet.id_str, legacy, views: null };
    if (!trim) Object.assign(data, { __typename: 'Tweet', core: { user_results: { result: user } } });
    return data;
}

function profile(raw, handle) {
    const user = raw.legacy;
    if (!validId(raw.rest_id) || !same(raw.core?.screen_name || user?.screen_name, handle) ||
        !(raw.core?.name || user?.name) || !count(user?.followers_count) || !count(user?.friends_count)) {
        throw Error('Invalid profile');
    }
    if (user.protected || raw.privacy?.protected) throw Object.assign(Error('Unavailable'), { statusCode: 404 });
    return select(raw, profileFields);
}

function validateTweet(row, expectedId) {
    if (!validId(row?.rest_id) || (expectedId && row.rest_id !== expectedId) ||
        (row.legacy?.id_str != null && row.legacy.id_str !== row.rest_id) ||
        typeof row.legacy?.full_text !== 'string' || !row.legacy.full_text.trim() || !row.legacy.created_at ||
        !count(row.legacy.favorite_count) || !count(row.legacy.retweet_count)) throw Error('Invalid tweet');
    const author = row.core?.user_results?.result;
    if (author?.privacy?.protected || author?.legacy?.protected) {
        throw Object.assign(Error('Unavailable'), { statusCode: 404 });
    }
}

function tweetData(raw, target, direct) {
    const item = direct ? publicTweet(raw.find(t => t?.id_str === target.id), target.author, target.trim) : raw;
    validateTweet(item, target.id);
    return select(item, target.trim ? 'rest_id views legacy' : tweetFields);
}

function profileTweets(raw, target, direct) {
    const items = direct ? raw : raw.tweets;
    if (!Array.isArray(items) || (!items.length && (direct || raw.message))) throw Error('Missing tweets');
    const seen = new Set();
    const tweets = items.map(item => {
        const row = direct ? publicTweet(item, target.handle, target.trim) : item;
        validateTweet(row);
        const author = row.core?.user_results?.result;
        const handle = author?.core?.screen_name || author?.legacy?.screen_name;
        if (seen.has(row.rest_id) || (handle && !same(handle, target.handle))) throw Error('Wrong timeline');
        if (row.url) {
            const match = typeof row.url === 'string' &&
                row.url.match(/^https:\/\/(?:www\.)?(?:x|twitter)\.com\/(\w+)\/status\/(\d+)\/?(?:[?#].*)?$/i);
            if (!match || !same(match[1], target.handle) || match[2] !== row.rest_id) throw Error('Wrong tweet link');
        }
        seen.add(row.rest_id);
        return { ...select(row, target.trim ? 'rest_id views source legacy' : tweetFields),
            url: 'https://x.com/' + target.handle + '/status/' + row.rest_id };
    });
    return { handle: target.handle, total_returned: tweets.length, tweets };
}

function community(raw, target) {
    if (raw.rest_id !== target.id || typeof raw.name !== 'string' || !raw.name.trim() || !count(raw.member_count)) {
        throw Error('Invalid community');
    }
    return select(raw, '__typename actions created_at creator_results custom_banner_media default_banner_media ' +
        'description id invites_result is_member is_nsfw join_policy join_requests_result member_count ' +
        'members_facepile_results name rest_id role rules trending_hashtags_slice');
}

function communityTweets(raw, target) {
    if (!Array.isArray(raw.tweets) || (!raw.tweets.length && raw.message) ||
        (raw.community_id && raw.community_id !== target.id)) throw Error('Invalid community feed');
    const seen = new Set();
    const tweets = raw.tweets.map(tweet => {
        const id = tweet.id_str || tweet.id;
        const user = tweet.user;
        if (!validId(id) || seen.has(id) || typeof tweet.full_text !== 'string' || !tweet.full_text.trim() ||
            !tweet.created_at || (tweet.community_id && tweet.community_id !== target.id)) throw Error('Invalid community tweet');
        seen.add(id);
        if (tweet.view_count != null && !count(tweet.view_count) &&
            !(typeof tweet.view_count === 'string' && /^\d+$/.test(tweet.view_count))) throw Error('Invalid views');
        const stats = { views: tweet.view_count == null ? null : Number(tweet.view_count),
            likes: tweet.favorite_count ?? null, retweets: tweet.retweet_count ?? null, replies: tweet.reply_count ?? null,
            quotes: tweet.quote_count ?? null, bookmarks: tweet.bookmark_count ?? null };
        if (Object.values(stats).some(n => n != null && !count(n))) throw Error('Invalid engagement');
        return { id, text: tweet.full_text, created_at: tweet.created_at, url: 'https://x.com/i/web/status/' + id,
            lang: tweet.lang || null, stats, author: user ? { id: user.rest_id || '', name: user.core?.name || '',
                handle: user.core?.screen_name || '', avatar: user.avatar?.image_url || null,
                is_verified: user.is_blue_verified ?? null } : null };
    });
    return { url: target.url, total_returned: tweets.length, tweets };
}

function normalize(name, raw, target, direct = false) {
    if (!raw || (!direct && (raw.success !== true || raw.error)) ||
        (direct && (!Array.isArray(raw) || !raw.length))) throw Error('Missing result');
    let data;
    switch (name) {
        case 'profile':
            data = profile(direct ? publicUser(raw[0]?.user, target.handle) : raw, target.handle);
            break;
        case 'profileTweets': data = profileTweets(raw, target, direct); break;
        case 'tweet': data = tweetData(raw, target, direct); break;
        case 'community': data = community(raw, target); break;
        case 'communityTweets': data = communityTweets(raw, target); break;
        case 'transcript':
            if (typeof raw.transcript !== 'string' || !raw.transcript.trim() || /^\s*<(?:html|!doctype)/i.test(raw.transcript)) {
                throw Error('Unavailable transcript');
            }
            data = { url: target.url, transcript: raw.transcript };
            break;
        default: throw Error('Unknown Twitter endpoint');
    }
    const cached = !direct && (raw.cached === true || raw.cached_at != null);
    if (['profile', 'tweet', 'transcript'].includes(name)) {
        Object.assign(data, { cached, cached_at: direct ? null : raw.cached_at ?? null });
    }
    return { data, cached, credits_charged: direct ? 1 : raw.credits_charged };
}

module.exports = { parseTimeline, readTimeline, normalize };
