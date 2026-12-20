const { dates, types, durations } = require('../scrapers/youtube-search');
const { getSearch, canFallback } = require('../services/youtube-search');
const { decodeCursor } = require('../services/youtube-cursor');
const { ProfileBusyError } = require('../services/instagram-capacity');

const cursorError = 'Invalid or expired continuationToken. Omit it to restart pagination.';
const balanceError = 'Insufficient credits. This request requires 1 credit.';
const guidance = [
    'Provide a non-empty query of up to 500 characters.',
    'Set sortBy to relevance or popular.',
    'Set uploadDate to today, week, month or year.',
    'Set type to all, video, shorts, channel, playlist or live.',
    'Set duration to short, medium or long for video searches.',
    'Set region to a two-letter country code such as US or NG.',
    'Set includeExtras to true or false.'
];

function searchTarget(input) {
    const { query, sortBy: sort = 'relevance', uploadDate, duration, region = 'US', includeExtras = 'false' } = input;
    const type = input.type ?? 'all';
    if (typeof query !== 'string' || !query.trim() || query.length > 500 || /[\x00-\x1f]/.test(query)) throw Error(guidance[0]);
    if (!['relevance', 'popular'].includes(sort)) throw Error(guidance[1]);
    if (uploadDate !== undefined && (typeof uploadDate !== 'string' || !Object.hasOwn(dates, uploadDate))) throw Error(guidance[2]);
    if (typeof type !== 'string' || !Object.hasOwn(types, type)) throw Error(guidance[3]);
    if (duration !== undefined && (typeof duration !== 'string' || !Object.hasOwn(durations, duration) ||
        !['all', 'video'].includes(type))) throw Error(guidance[4]);
    if (typeof region !== 'string' || !/^[a-z]{2}$/i.test(region)) throw Error(guidance[5]);
    if (!['true', 'false'].includes(includeExtras)) throw Error(guidance[6]);
    const target = { kind: 'search/' + type, search: true, query: query.trim(), sort, uploadDate, duration,
        region: region.toUpperCase(), type, includeExtras: includeExtras === 'true' };
    target.path = JSON.stringify(target);
    return target;
}

function youtubeSearch({ chargeProfile, logApiRequest, sequenzy, lookup = getSearch }) {
    return async function search(req, res) {
        const params = {};
        async function send(status, body) {
            res.locals.profileLogged = true;
            await logApiRequest(req, '/v1/youtube/search', body.credits_charged, params, status);
            return res.status(status).json(body);
        }
        const fail = (status, error) => send(status, { success: false, error, credits_charged: 0 });
        let target;
        try { target = searchTarget(req.query); }
        catch (error) { return fail(400, error.message); }
        const { cache_max_age: age, continuationToken, cursor } = req.query;
        if (age !== undefined && !['1d', '3d', '7d', '14d', '30d'].includes(age)) return fail(400, 'Invalid cache_max_age.');
        if (continuationToken !== undefined && cursor !== undefined && continuationToken !== cursor) return fail(400, cursorError);
        target.continuationToken = continuationToken ?? cursor;
        try { target.cursor = decodeCursor(target.continuationToken, target); }
        catch { return fail(400, cursorError); }
        if (target.cursor?.managed && !canFallback(target)) return fail(400, cursorError);
        Object.assign(params, { queryLength: target.query.length, sortBy: target.sort, region: target.region,
            uploadDate: target.uploadDate, type: target.type, duration: target.duration,
            includeExtras: target.includeExtras, paginated: !!target.cursor, cache_max_age: age });
        if (req.user.credits < 1) return fail(403, balanceError);
        try {
            const result = await lookup(target, age, req.user, chargeProfile, req.method);
            if (result.credits_charged && result.credits_remaining === 200) {
                sequenzy.trackCreditDepletion(req.user, result.credits_remaining);
            }
            return send(200, { success: true, ...result });
        } catch (error) {
            if (error instanceof ProfileBusyError) {
                res.set('Retry-After', '5');
                return fail(503, 'Search busy.');
            }
            if (error.statusCode === 400) return fail(400, cursorError);
            if (error.statusCode === 403) return fail(403, balanceError);
            return fail([404, 429, 502, 504].includes(error.statusCode) ? error.statusCode : 500, 'Search unavailable.');
        }
    };
}

module.exports = { youtubeSearch, searchTarget };
