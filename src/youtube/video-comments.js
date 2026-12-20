const { parseVideoUrl } = require('../scrapers/youtube-video');
const { getComments } = require('../services/youtube-video-comments');
const { decodeCursor } = require('../services/youtube-cursor');
const { ProfileBusyError } = require('../services/instagram-capacity');

const balanceError = 'Insufficient credits. This request requires 1 credit.';
const cursorError = 'Invalid or expired continuationToken. Omit it to restart pagination.';

function commentTarget(url, order = 'top') {
    const video = parseVideoUrl(url);
    if (!video || !['top', 'newest'].includes(order)) return;
    const kind = video.short ? 'short' : 'video';
    return { ...video, kind: kind + '/' + order, comments: true, sort: order, path: 'comments/' + kind + '/' + video.id };
}

function videoComments({ chargeProfile, logApiRequest, sequenzy, lookup = getComments }) {
    return async function comments(req, res) {
        const { url, order, continuationToken, cursor, cache_max_age: age } = req.query;
        const params = {};
        async function send(status, body) {
            res.locals.profileLogged = true;
            await logApiRequest(req, '/v1/youtube/video/comments', body.credits_charged, params, status);
            return res.status(status).json(body);
        }
        const fail = (status, error) => send(status, { success: false, error, credits_charged: 0 });
        if (order !== undefined && !['top', 'newest'].includes(order)) return fail(400, 'Set order to top or newest.');
        const target = commentTarget(url, order);
        if (!target) return fail(400, 'Provide a YouTube video or Short URL in url.');
        if (age !== undefined && !['1d', '3d', '7d', '14d', '30d'].includes(age)) return fail(400, 'Invalid cache_max_age.');
        if (continuationToken !== undefined && cursor !== undefined && continuationToken !== cursor) return fail(400, cursorError);
        target.continuationToken = continuationToken ?? cursor;
        try { target.cursor = decodeCursor(target.continuationToken, target); }
        catch { return fail(400, cursorError); }
        Object.assign(params, { videoId: target.id, order: target.sort, paginated: !!target.cursor, cache_max_age: age });
        if (req.user.credits < 1) return fail(403, balanceError);
        try {
            const result = await lookup(target, age, req.user, chargeProfile, req.method);
            if (result.credits_charged && result.credits_remaining === 200) {
                sequenzy.trackCreditDepletion(req.user, result.credits_remaining);
            }
            const { comments, continuationToken, credits_charged, credits_remaining } = result;
            return send(200, { success: true, comments, continuationToken, credits_charged, credits_remaining });
        } catch (error) {
            if (error instanceof ProfileBusyError) {
                res.set('Retry-After', '5');
                return fail(503, 'Comments lookup busy.');
            }
            if (error.commentsDisabled) return fail(403, 'Comments are disabled for this video.');
            if (error.statusCode === 400) return fail(400, cursorError);
            if (error.statusCode === 403) return fail(403, balanceError);
            if (error.statusCode === 404) return fail(404, 'YouTube video unavailable.');
            return fail([429, 502, 504].includes(error.statusCode) ? error.statusCode : 500, 'Comments unavailable.');
        }
    };
}

module.exports = { videoComments, commentTarget };
