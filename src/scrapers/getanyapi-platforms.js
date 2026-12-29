const googleFilters = { 'last-hour': '1h', 'last-day': '1d', 'last-week': '7d', 'last-year': '1y' };

function placeId(target) {
    const url = new URL(target.url);
    const hex = url.pathname.match(/!1s0x[\da-f]+:(0x[\da-f]{1,16})\b/i)?.[1];
    return url.searchParams.get('query_place_id') || url.searchParams.get('cid') ||
        (hex && BigInt(hex).toString()) || url.pathname.match(/!1s(ChIJ[\w-]+)/)?.[1];
}

module.exports = {
    '/v1/google/search': {
        sku: 'google.search', eligible: t => t.date_posted !== 'last-month',
        input: t => ({ query: t.query, gl: t.region?.toLowerCase(), timeframe: googleFilters[t.date_posted], page: t.page }),
        map: d => ({ query: d.query, results: d.results.map(r => ({ title: r.title, url: r.link, description: r.snippet })) })
    },
    '/v1/twitter/community': {
        sku: 'twitter.community', input: t => ({ url: t.url }),
        map: d => ({ rest_id: d.id, name: d.name, description: d.description, member_count: d.memberCount,
            join_policy: d.joinPolicy, is_nsfw: d.nsfw, created_at: d.createdUtc == null ? null : d.createdUtc * 1000,
            creator_results: d.creatorHandle ? { result: { core: { screen_name: d.creatorHandle } } } : null,
            rules: d.rules?.map(r => ({ name: r.name })) })
    },
    '/v1/twitter/community/tweets': {
        sku: 'twitter.community_tweets', input: t => ({ url: t.url }),
        map: d => ({ tweets: d.tweets.map(r => ({ id_str: r.id, full_text: r.text,
            created_at: new Date(r.createdUtc * 1000).toUTCString(), lang: r.lang, favorite_count: r.favoriteCount,
            reply_count: r.replyCount, retweet_count: r.retweetCount, quote_count: r.quoteCount, view_count: r.views,
            user: { core: { name: r.authorName, screen_name: r.authorHandle }, is_blue_verified: r.authorVerified }
        })) })
    },
    '/v1/facebook/profile/events': {
        sku: 'facebook.profile_events', input: t => ({ url: t.url, cursor: t.cursor }),
        map: d => ({ cursor: d.nextCursor, has_next_page: d.hasNextPage, total_count: d.totalCount,
            events: d.events.map(r => ({ id: r.id, url: r.url, name: r.name, start_timestamp: r.startTimestamp,
                day_time_sentence: r.dayTimeSentence, is_canceled: r.isCanceled, is_past: r.isPast,
                is_online_or_detected_online: r.isOnline, event_creator: { name: r.creatorName },
                event_place: { contextual_name: r.placeName, location: { reverse_geocode: { city: r.city } } }
            })) })
    },
    '/v1/facebook/adLibrary/ad/transcript': {
        sku: 'facebook.ad_transcript', input: t => ({ id: t.id }),
        map: d => ({ ad_id: d.adId, transcript_available: d.transcriptAvailable, transcript: d.transcript }),
        convert: (raw, t) => require('./facebook-ads').normalize('transcript', raw, t)
    },
    '/v1/trustpilot/search': {
        sku: 'trustpilot.search', input: t => ({ query: t.query }),
        map: d => ({ data: { has_more: d.hasMore, items: d.items.map(r => ({
            id: r.id, domain: r.domain, username: r.domain, name: r.name, display_name: r.name,
            url: r.url, avatar_url: r.image, location: r.city, external_url: r.website
        })) } }),
        convert: (raw, t) => require('./trustpilot').normalize('search', raw, t)
    },
    '/v1/gmaps/reviews': {
        sku: 'maps.reviews', eligible: t => !!placeId(t),
        input: t => ({ placeId: placeId(t), limit: t.limit, language: 'en', sort: require('../services/gmaps').sortNames[t.sort] }),
        map(d, t) {
            const id = placeId(t);
            return { rows: d.items.map(r => {
                if (!/^\d+$/.test(id) && id !== r.placeId) throw Error('Wrong place');
                return { reviewId: r.reviewId, placeId: r.placeId, name: r.author, text: r.text, stars: r.rating,
                    likesCount: r.likes, responseFromOwnerText: r.ownerResponse, publishedAt: r.publishedAgo,
                    publishedAtDate: r.createdUtc == null ? null : new Date(r.createdUtc * 1000).toISOString() };
            }) };
        },
        convert: (raw, t) => require('./gmaps').normalize(raw.rows, t, true)
    }
};
