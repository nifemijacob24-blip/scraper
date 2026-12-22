const { getGoogleSearch, endpoint } = require('../services/google-search');
const dateFilters = new Set(['last-hour', 'last-day', 'last-week', 'last-month', 'last-year']);
const { ProfileBusyError } = require('../services/instagram-capacity');

function searchTarget({ query, region, date_posted, page = '1', cache_max_age }) {
    if (typeof query !== 'string' || !query.trim() || /[\x00-\x1f\x7f]/.test(query)) {
        throw Error('Provide a non-empty search term in query.');
    }
    if (region !== undefined && (typeof region !== 'string' || !/^[a-z]{2}$/i.test(region))) {
        throw Error('Set region to a two-letter country code such as US or NG.');
    }
    if (date_posted !== undefined && (typeof date_posted !== 'string' || !dateFilters.has(date_posted))) {
        throw Error('Set date_posted to last-hour, last-day, last-week, last-month or last-year.');
    }
    if (typeof page !== 'string' || !/^(?:[1-9]|10|11)$/.test(page)) {
        throw Error('Page number must be between 1 and 11.');
    }
    if (cache_max_age !== undefined && !['1d', '3d', '7d', '14d', '30d'].includes(cache_max_age)) {
        throw Error('Invalid cache_max_age.');
    }
    return { query: query.trim(), region: region?.toUpperCase(), date_posted, page: Number(page), cache_max_age };
}

function googleSearch({ chargeProfile, logApiRequest, sequenzy, lookup = getGoogleSearch }) {
    return async (req, res) => {
        const params = {};
        async function send(status, body) {
            res.locals.profileLogged = true;
            await logApiRequest(req, endpoint, body.credits_charged, params, status);
            return res.status(status).json(body);
        }
        const fail = (status, error) => send(status, { success: false, error, credits_charged: 0 });
        let target;
        try { target = searchTarget(req.query); }
        catch (error) { return fail(400, error.message); }
        const { query, ...options } = target;
        Object.assign(params, options, { queryLength: query.length });
        const insufficient = 'Insufficient credits. This request requires 1 credit.';
        if (req.user.credits < 1) return fail(403, insufficient);
        try {
            let remaining = req.user.credits;
            const result = await lookup(target, async cost => {
                remaining = await chargeProfile(req.user, cost);
                if (remaining === 200) sequenzy.trackCreditDepletion(req.user, remaining);
            }, req.user.credits, req.method);
            return send(200, { success: true, credits_remaining: remaining,
                credits_charged: result.credits_charged, results: result.data.results });
        } catch (error) {
            if (error instanceof ProfileBusyError) {
                res.set('Retry-After', '5');
                return fail(503, 'Search busy.');
            }
            if (error.statusCode === 403) return fail(403, insufficient);
            const status = [400, 404, 422, 429, 502, 503, 504].includes(error.statusCode) ? error.statusCode : 500;
            return fail(status, 'Search unavailable.');
        }
    };
}

module.exports = { googleSearch, searchTarget };
