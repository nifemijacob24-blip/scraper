const { createLookup, endpoint } = require('../services/reddit-details');
const { ProfileBusyError } = require('../services/instagram-capacity');

function parseName(value) {
    if (typeof value !== 'string' || value.length > 2048) return null;
    const input = value.trim().split(/[?#]/)[0];
    const match = /^(?:(?:https?:\/\/)?(?:(?:www|old|new|m)\.)?reddit\.com\/r\/|\/?r\/)?([a-z0-9_]{2,21})\/?$/i.exec(input);
    return match?.[1];
}

function details({ logApiRequest, chargeProfile, sequenzy, lookup = createLookup() }) {
    return async (req, res) => {
        res.locals.profileLogged = true;
        const { url, subreddit, name, cache_max_age: age } = req.query;
        const target = parseName(url ?? subreddit ?? name);
        const params = target ? { subreddit: target } : {};
        async function send(status, body) {
            await logApiRequest(req, endpoint, body.credits_charged, params, status);
            return res.status(status).json(body);
        }
        const fail = (status, error) => send(status, { success: false, credits_charged: 0, error });
        const balance = 'Insufficient credits. This request requires 1 credit.';
        if (!target) return fail(400, 'Provide subreddit, name or url as a community name, r/name or Reddit community URL.');
        if (age !== undefined && !['1d', '3d', '7d', '14d', '30d'].includes(age)) return fail(400, 'Invalid cache_max_age.');
        if (age) params.cache_max_age = age;
        if (req.user.credits < 1) return fail(403, balance);
        try {
            const result = await lookup(target, age, req.user, chargeProfile, req.method);
            if (result.credits_charged && result.credits_remaining === 200) {
                sequenzy.trackCreditDepletion(req.user, 200);
            }
            return send(200, { success: true, ...result });
        } catch (error) {
            if (error instanceof ProfileBusyError) {
                res.set('Retry-After', '5');
                return fail(503, 'Busy');
            }
            if (error.statusCode === 403) return fail(403, balance);
            if (error.statusCode === 404) return fail(404, 'Subreddit unavailable.');
            return fail([429, 502, 504].includes(error.statusCode) ? error.statusCode : 500, 'Lookup failed');
        }
    };
}

module.exports = { details };
