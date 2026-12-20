const { parseTarget } = require('../scrapers/youtube');
const { getChannel } = require('../services/youtube-channel');
const { getVideos } = require('../services/youtube-channel-videos');
const { getPlaylists } = require('../services/youtube-channel-playlists');
const { getLives } = require('../services/youtube-channel-lives');
const { getCommunityPosts } = require('../services/youtube-channel-community-posts');
const { getShorts } = require('../services/youtube-channel-shorts');
const { decodeCursor } = require('../services/youtube-cursor');
const { ProfileBusyError } = require('../services/instagram-capacity');

const ages = new Set(['1d', '3d', '7d', '14d', '30d']);
const balanceError = 'Insufficient credits. This request requires 1 credit.';

const cursorError = 'Invalid or expired continuationToken. Omit it to restart pagination.';

function channelDetails({ chargeProfile, logApiRequest, sequenzy, videos, playlists, lives, posts, shorts, lookup }) {
    const feed = shorts ? 'shorts' : posts ? 'posts' : lives ? 'lives' : playlists ? 'playlists' : videos ? 'videos' : null;
    lookup ??= feed ? { shorts: getShorts, posts: getCommunityPosts, lives: getLives, playlists: getPlaylists, videos: getVideos }[feed] : getChannel;
    const endpoint = '/v1/youtube/channel' + (posts ? '/community-posts' : feed ? '/' + feed : '');
    return async function channel(req, res) {
        const target = parseTarget(feed ? { handle: req.query.handle, channelId: req.query.channelId } : req.query);
        const age = req.query.cache_max_age;
        const params = target ? { [target.kind]: target.value } : {};
        if (ages.has(age)) params.cache_max_age = age;

        async function send(status, body) {
            res.locals.profileLogged = true;
            await logApiRequest(req, endpoint, body.credits_charged, params, status);
            return res.status(status).json(body);
        }
        const fail = (status, error) => send(status, { success: false, error, credits_charged: 0 });
        if (feed) {
            if (!target) return fail(400, 'Provide a YouTube handle or a 24-character channelId starting with UC.');
            const { continuationToken, cursor } = req.query;
            if (shorts) {
                const { sort = 'newest' } = req.query;
                if (!['newest', 'latest', 'popular'].includes(sort)) return fail(400, 'Set sort to newest or popular.');
                target.sort = sort === 'latest' ? 'newest' : sort;
                params.sort = target.sort;
            }
            if (videos) {
                const { sort = 'latest', includeExtras, is_paid_promotions } = req.query;
                if (!['latest', 'newest', 'popular', 'oldest'].includes(sort)) return fail(400, 'Set sort to latest, popular or oldest.');
                if ([includeExtras, is_paid_promotions].some(v => ![undefined, 'true', 'false'].includes(v))) {
                    return fail(400, 'Set includeExtras and is_paid_promotions to true or false.');
                }
                target.sort = sort === 'newest' ? 'latest' : sort;
                Object.assign(params, { sort: target.sort, includeExtras, is_paid_promotions });
            }
            if (!videos) target[feed] = true;
            if (continuationToken !== undefined && cursor !== undefined && continuationToken !== cursor) return fail(400, cursorError);
            target.continuationToken = continuationToken ?? cursor;
            try { target.cursor = decodeCursor(target.continuationToken, target); }
            catch { return fail(400, cursorError); }
            params.paginated = !!target.cursor;
        }
        if (!target) return fail(400, 'Provide a YouTube handle, a 24-character channelId starting with UC, or a YouTube channel url. You can also pass any of these in q.');
        if (age !== undefined && !ages.has(age)) return fail(400, 'Invalid cache_max_age.');
        if (req.user.credits < 1) return fail(403, balanceError);

        try {
            const result = await lookup(target, age, req.user, chargeProfile, req.method);
            if (result.credits_charged && result.credits_remaining === 200) {
                sequenzy.trackCreditDepletion(req.user, result.credits_remaining);
            }
            if (feed) {
                const { continuationToken, credits_remaining, credits_charged } = result;
                const items = videos ? { found: result.found, videos: result.videos } : { [feed]: result[feed] };
                return send(200, { success: true, ...items, continuationToken, credits_remaining, credits_charged });
            }
            return send(200, { success: true, ...result });
        } catch (error) {
            if (error instanceof ProfileBusyError) {
                res.set('Retry-After', '5');
                return fail(503, 'Channel lookup busy.');
            }
            if (feed && error.statusCode === 400) return fail(400, cursorError);
            if (error.statusCode === 403) return fail(403, balanceError);
            if (error.statusCode === 404) return fail(404, 'YouTube channel unavailable.');
            return fail([429, 502, 504].includes(error.statusCode) ? error.statusCode : 500, 'Channel lookup failed.');
        }
    };
}

module.exports = { channelDetails };
