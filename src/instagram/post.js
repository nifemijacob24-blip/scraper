const { parseShortcode } = require('../scrapers/instagram-post');
const { getPostDetails } = require('../services/instagram-post');
const { ProfileBusyError } = require('../services/instagram-capacity');
const { notifyProfileFailure } = require('../utils/notifier');

function postDetails({ instagramCacheAges, chargeProfile, sequenzy, logApiRequest,
    lookup = getPostDetails, notify = notifyProfileFailure }) {
    return async function instagramPost(req, res) {
        const shortcode = parseShortcode(req.query.shortcode);
        const { region, trim, download_media, cache_max_age } = req.query;
        const badRequest = error => res.status(400).json({ success: false, credits_charged: 0, error });
        if (!shortcode) return badRequest('Expected a shortcode or Instagram post URL.');
        if (region !== undefined && (typeof region !== 'string' || !/^[a-z]{2}$/i.test(region))) {
            return badRequest('Expected a two-letter region.');
        }
        for (const value of [trim, download_media]) {
            if (value !== undefined && (typeof value !== 'string' || !/^(true|false)$/i.test(value))) {
                return badRequest('Expected true or false for trim and download_media.');
            }
        }
        if (cache_max_age !== undefined && !instagramCacheAges.has(cache_max_age)) {
            return badRequest('Invalid cache_max_age.');
        }
        if (req.user.credits < 1) {
            return res.status(403).json({ success: false, credits_charged: 0, error: 'Insufficient credits.' });
        }

        const endpoint = '/v1/instagram/post';
        const params = { shortcode, region: region?.toUpperCase(), trim: trim?.toLowerCase() === 'true',
            download_media: download_media?.toLowerCase() === 'true', cache_max_age };
        try {
            let remaining = req.user.credits;
            const result = await lookup(params, async cost => {
                remaining = await chargeProfile(req.user, cost);
                if (remaining + cost > 200 && remaining <= 200) sequenzy.trackCreditDepletion(req.user, remaining);
            }, req.user.credits);
            res.locals.profileLogged = true;
            await logApiRequest(req, endpoint, result.credits_charged, params, 200);
            return res.status(200).json({ success: true, status: 'success', credits_remaining: remaining, ...result });
        } catch (error) {
            const busy = error instanceof ProfileBusyError;
            const statusCode = busy ? 503 : error.name === 'TimeoutError' ? 504 : error.statusCode || 500;
            const errorMsg = busy ? error.message : statusCode === 404 ? 'Instagram post unavailable.' :
                statusCode === 429 ? 'Rate limit exceeded. Please retry later.' :
                statusCode === 403 && error.message === 'Insufficient credits.' ?
                    (params.download_media ? 'Insufficient credits. A fresh post with media download requires 11 credits.' : error.message) :
                'Unable to retrieve Instagram post.';
            if (busy) res.set('Retry-After', '5');
            if (statusCode >= 500 || statusCode === 429 || statusCode === 401 ||
                (statusCode === 403 && error.message !== 'Insufficient credits.')) {
                Promise.resolve().then(() => notify({ stage: busy ? 'Queue' : 'Endpoint',
                    shortcode, statusCode, errorMsg })).catch(() => {});
            }
            await logApiRequest(req, endpoint, 0, params, statusCode);
            return res.status(statusCode).json({ success: false, credits_charged: 0, error: errorMsg });
        }
    };
}

module.exports = { postDetails };
