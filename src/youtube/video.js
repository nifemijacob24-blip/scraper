const { captionLanguage } = require('../scrapers/youtube-transcript');
const { parseVideoUrl } = require('../scrapers/youtube-video');
const { getTranscript } = require('../services/youtube-transcript');
const { getVideo } = require('../services/youtube-video');
const { ProfileBusyError } = require('../services/instagram-capacity');

const ages = new Set(['1d', '3d', '7d', '14d', '30d']);
const balanceError = 'Insufficient credits. This request requires 1 credit.';

function videoRoute({ chargeProfile, logApiRequest, sequenzy, lookup }, transcript) {
    lookup ??= transcript ? getTranscript : getVideo;
    const endpoint = transcript ? '/v1/youtube/transcript' : '/v1/youtube/video';
    return async function video(req, res) {
        const { url, language = transcript ? undefined : 'en', cache_max_age: age } = req.query;
        const target = parseVideoUrl(url);
        const params = {};
        async function send(status, body) {
            res.locals.profileLogged = true;
            await logApiRequest(req, endpoint, body.credits_charged, params, status);
            return res.status(status).json(body);
        }
        const fail = (status, error) => send(status, { success: false, error, credits_charged: 0 });
        if (!target) return fail(400, 'Provide a YouTube video or Short URL in url.');
        if (transcript) {
            target.language = captionLanguage(language);
            if (target.language === null) return fail(400, 'Set language to a caption code such as en or en-US.');
        } else if (typeof language !== 'string' || !/^[a-z]{2}$/i.test(language)) {
            return fail(400, 'Set language to a two-letter language code such as en, es or fr.');
        }
        if (age !== undefined && !ages.has(age)) return fail(400, 'Invalid cache_max_age.');
        if (!transcript) target.language = language.toLowerCase();
        Object.assign(params, { videoId: target.id, language: target.language, cache_max_age: age });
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
                return fail(503, 'Video lookup busy.');
            }
            if (error.statusCode === 403) return fail(403, balanceError);
            if (error.statusCode === 404) return fail(404, transcript ? 'YouTube transcript unavailable.' : 'YouTube video unavailable.');
            return fail([429, 502, 504].includes(error.statusCode) ? error.statusCode : 500, 'Video lookup failed.');
        }
    };
}

module.exports = {
    videoDetails: options => videoRoute(options, false),
    transcriptDetails: options => videoRoute(options, true)
};
