// Only known client guidance may pass through. Never serialize an upstream error,
// request URL, stack, extra diagnostic fields or a provider's billing information.
const guidance = new Set([
    'Profile region requires fresh results. Omit cache_max_age.',
    'Set sort_by to latest or popular.',
    'Set include_pinned to true or false.',
    'Use max_cursor from the previous page or omit it to start over.',
    'Profile videos require fresh results. Omit cache_max_age.',
    'Set get_transcript, trim and download_media to true or false.',
    'Set use_ai_as_fallback to true or false.',
    'TikTok transcripts require fresh results. Omit cache_max_age.',
    'Live status requires fresh results. Omit cache_max_age.',
    'Provide a TikTok video URL such as https://www.tiktok.com/@handle/video/123456789.',
    'Set cursor to the number from the previous page or omit it to start over.',
    'Video comments require fresh results. Omit cache_max_age.',
    'Provide a TikTok handle or numeric user_id.',
    'Provide a TikTok handle with up to 24 letters, numbers, underscores or periods.',
    'Set user_id to a positive numeric TikTok ID.',
    'Use min_time from the previous page or omit it to restart.',
    'Followers require fresh results. Omit cache_max_age.',
    'User search requires fresh results. Omit cache_max_age.',
    'Set date_posted to yesterday, this-week, this-month, last-3-months, last-6-months or all-time.',
    'Set sort_by to relevance, most-liked or date-posted.',
    'Set trim to true or false.',
    'Provide a non-empty search term in query.',
    'Set date_posted to last-hour, last-day, last-week, last-month or last-year.',
    'Provide subreddit, name or url as a community name, r/name or Reddit community URL.',
    'Subreddit unavailable.',
    'Set order to top or newest.',
    'Comments are disabled for this video.',
    'Provide a non-empty query of up to 500 characters.',
    'Set sortBy to relevance or popular.',
    'Set uploadDate to today, week, month or year.',
    'Set type to all, video, shorts, channel, playlist or live.',
    'Set duration to short, medium or long for video searches.',
    'Set region to a two-letter country code such as US or NG.',
    'Set includeExtras to true or false.',
    'Provide a YouTube video or Short URL in url.',
    'Set language to a two-letter language code such as en, es or fr.',
    'YouTube video unavailable.',
    'YouTube transcript unavailable.',
    'Set language to a caption code such as en or en-US.',
    'Provide a YouTube handle, a 24-character channelId starting with UC, or a YouTube channel url. You can also pass any of these in q.',
    'YouTube channel unavailable.',
    'Provide a YouTube handle or a 24-character channelId starting with UC.',
    'Set sort to latest, popular or oldest.',
    'Set sort to newest or popular.',
    'Set includeExtras and is_paid_promotions to true or false.',
    'Invalid or expired continuationToken. Omit it to restart pagination.',
    'Provide an Instagram post or reel URL in url.',
    'Set include_replies to true or false.',
    'Comments changed. Restart pagination from the first page.',
    'Provide user_id as a positive numeric Instagram user ID.',
    'Use the cursor from the previous page, or omit cursor to start over.',
    'Provide a non-empty search term using q or query.',
    'Invalid Instagram handle.', 'Expected a positive numeric Instagram userId.',
    'Expected an Instagram handle or profile URL.', 'Invalid posts cursor.',
    'Expected a valid user_id, handle or Instagram profile URL.',
    'Expected a shortcode or Instagram post URL.', 'Expected a two-letter region.',
    'Expected true or false for trim and download_media.',
    'Invalid or expired cursor. Restart pagination.', 'Timeline changed. Restart pagination.',
    'The account is private.', 'Instagram account not found.', 'Instagram profile not found.',
    'Instagram post unavailable.', 'No transcribable video found.', 'Indeed job was not found.',
    '404 Not Found: The requested API endpoint does not exist.',
    '405 Method Not Allowed. Use GET or POST.'
]);

const legacyValidation = new Set([
    "'page' parameter must be between 1 and 7 due to public pagination limits.",
    "Invalid Facebook URL or handle provided.",
    "Invalid LinkedIn URL or handle provided.",
    "Invalid LinkedIn URL provided.",
    "Invalid LinkedIn company URL or handle provided.",
    "Invalid Reddit post URL",
    "Maximum pagination limit reached. LinkedIn only allows up to cursor 11 for public search.",
    "Missing 'location'.",
    "Missing 'zpid' or 'url'.",
    "Missing or invalid parameter 'asin'. Must be a standard 10-character Amazon ID.",
    "Missing or invalid parameter 'keyword'.",
    "Missing or invalid parameter 'url'. Must be a valid Amazon storefront URL.",
    "Missing or invalid parameter 'url'. Must be a valid Google Maps URL.",
    "Missing required parameter 'channelId' or 'handle'",
    "Missing required parameter 'domain'.",
    "Missing required parameter 'handle' or 'url'.",
    "Missing required parameter 'handle' or 'user_id'.",
    "Missing required parameter 'handle'.",
    "Missing required parameter 'profileUrl'.",
    "Missing required parameter 'q' (or 'query')",
    "Missing required parameter 'query'",
    "Missing required parameter 'query'.",
    "Missing required parameter 'subreddit' or 'name'",
    "Missing required parameter 'url'",
    "Missing required parameter 'url' or 'handle'.",
    "Missing required parameter 'url'.",
    "Missing required parameter 'userId'.",
    "Missing required parameter 'user_id'",
    "Missing required parameter (channelId, handle, or url)",
    "Missing required parameter. Provide either 'id' or 'url'.",
    "Missing required parameter. Provide either 'pageId' or 'companyName'.",
    "Missing required parameter. Provide either 'subreddit' or 'url'.",
    "Missing required parameter. Provide either 'url' or 'group_id'.",
    "Missing required parameter. Provide either 'url' or 'product_id'.",
    "Missing required parameter. Provide either 'url', 'handle', or 'pageId'.",
    "Missing required parameter. You must provide either 'handle' or 'user_id'.",
    "Missing required parameter. You must provide either 'url' or 'feedback_id'.",
    "Missing required parameters 'subreddit' and 'q' (or 'query')",
    "Missing required parameters. 'query', 'lat', and 'lng' are required.",
    "Missing required parameters. Both 'term' and 'location' are required.",
    "Page number must be between 1 and 11.",
    "Provide at least one core search parameter ('company', 'keyword', or 'companyId').",
    "Missing required parameter 'job_id'."
]);

const fallback = {
    400: 'Check the required parameters and their formats, then try again.',
    401: 'We could not authorize this request. Please try again later.',
    403: 'Access to this resource is unavailable.',
    404: 'The requested content was not found or is no longer public.',
    409: 'The results have changed. Restart pagination from the first page.',
    413: 'The request is too large. Reduce its size and try again.',
    422: 'The requested content could not be processed. Check the input and try again.',
    429: 'Too many requests. Wait a moment before trying again.',
    503: 'The service is busy. Please try again shortly.',
    504: 'The request timed out. Please try again.'
};

function publicMessage(status, message, retryAfter) {
    if (status === 503 && retryAfter === '5') return 'The service is busy. Try again in 5 seconds.';
    if (status === 400 && typeof message === 'string') {
        if (message === 'Invalid cache_max_age.' || message.startsWith("400 Bad Request: 'cache_max_age'")) {
            return 'Set cache_max_age to 1d, 3d, 7d, 14d or 30d, or omit it for fresh results.';
        }
        const validation = message.replace(/^400 Bad Request: /, '');
        if (legacyValidation.has(validation)) return validation;
    }
    if (status === 403 && typeof message === 'string') {
        if (message === '403 Forbidden: Missing API Key header.') return 'Provide your API key in x-api-key or Authorization: Bearer.';
        if (message === '403 Forbidden: Invalid API Key.') return 'Invalid API key. Check your key and try again.';
        if (/^(?:403 Forbidden: )?Insufficient credits\.(?: This request requires (?:up to )?\d+ credit(?:s|\(s\))?\.)?$/.test(message)) {
            return message.replace(/^403 Forbidden: /, '');
        }
        if (message === 'Insufficient credits. A fresh post with media download requires 11 credits.') return message;
    }
    if (status < 500 && guidance.has(message)) return message;
    return fallback[status] || 'We could not complete your request. Please try again later.';
}

function publicApiErrors(req, res, next) {
    const privateRoute = /^\/tiktok\/(?:profile(?:\/(?:videos|region))?|search\/(?:keyword|users)|user\/(?:followers|live)|video(?:\/(?:comments|transcript))?)\/?$/i.test(req.path) || /^\/google\/search\/?$/i.test(req.path) ||
        /^\/reddit\/subreddit\/details\/?$/i.test(req.path) || /^\/youtube\/(?:search|transcript|video(?:\/comments)?|channel(?:\/(?:videos|playlists|lives|community-posts|shorts))?)\/?$/i.test(req.path);
    if (privateRoute) res.set('Cache-Control', 'private, no-store');
    const json = res.json.bind(res);
    res.json = body => {
        if (res.statusCode < 400 && body?.success !== false) return json(body);
        const error = publicMessage(res.statusCode, body?.error, res.get('Retry-After'));
        const safe = { success: false, error };
        if (privateRoute || body?.credits_charged === 0) safe.credits_charged = 0;
        return json(safe);
    };
    next();
}

function unexpectedApiError(error, req, res, next) {
    if (res.headersSent) return next(error);
    const status = Number.isInteger(error.status) && error.status >= 400 && error.status < 600 ? error.status : 500;
    return res.status(status).json({ success: false, error: publicMessage(status) });
}

module.exports = { publicApiErrors, unexpectedApiError };
