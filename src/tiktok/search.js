const { ProfileBusyError } = require('../services/instagram-capacity');

function searchHandler({ endpoint, searchTarget, defaultLookup, logParams, freshCost = () => 1,
    includeBody = false, paginationError = 'Invalid or expired cursor. Restart pagination.' }, { chargeProfile, logApiRequest, sequenzy, lookup = defaultLookup }) {
    return async (req, res) => {
        const params = {};
        async function send(status, body) {
            res.locals.profileLogged = true;
            await logApiRequest(req, endpoint, body.credits_charged, params, status);
            return res.status(status).json(body);
        }
        const fail = (status, error) => send(status, { success: false, error, credits_charged: 0 });
        let target;
        try { target = searchTarget(includeBody && req.method === 'POST' ? { ...req.query, ...req.body } : req.query); }
        catch (error) { return fail(400, error.message); }
        const { query, cursor, ...options } = target;
        if (logParams) Object.assign(params, logParams(target));
        else Object.assign(params, options, { queryLength: query.length, paginated: !!cursor });
        const price = freshCost(target);
        const insufficient = 'Insufficient credits. This request requires ' + price + (price === 1 ? ' credit.' : ' credits.');
        if (req.user.credits < 1) return fail(403, insufficient);
        try {
            let remaining = req.user.credits;
            const result = await lookup(target, async cost => {
                remaining = await chargeProfile(req.user, cost);
                if (remaining + cost > 200 && remaining <= 200) sequenzy.trackCreditDepletion(req.user, remaining);
            }, req.user.credits, req.method);
            return send(200, { success: true, credits_remaining: remaining,
                credits_charged: result.credits_charged, ...result.data });
        } catch (error) {
            if (error instanceof ProfileBusyError) {
                res.set('Retry-After', '5');
                return fail(503, 'Search busy.');
            }
            if (error.statusCode === 403) return fail(403, insufficient);
            const status = [400, 404, 422, 429, 502, 503, 504].includes(error.statusCode) ? error.statusCode : 500;
            if (params.paginated && [400, 422].includes(status)) return fail(status, paginationError);
            return fail(status, 'Search unavailable.');
        }
    };
}

module.exports = { searchHandler };
