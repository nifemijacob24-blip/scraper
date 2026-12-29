const crypto = require('crypto');

const { createResultCache } = require('./src/services/result-cache');
const globalCacheStore = createResultCache(512, 512 * 1024);

function parseMaxAgeToMs(maxAgeStr) {
    if (!maxAgeStr) return 0;
    const days = parseInt(maxAgeStr.replace('d', ''), 10);
    if (isNaN(days)) return 0;
    return days * 24 * 60 * 60 * 1000;
}

const universalCacheMiddleware = (req, res, next) => {
    // These routes cache data only on opt-in. Never cache the HTTP response
    // with its caller-specific credit balance in browsers or intermediaries.
    if (/^\/twitter\/(?:profile(?:\/tweets)?|community(?:\/tweets)?|tweet(?:\/transcript)?)\/?$/i.test(req.path) ||
        /^\/facebook\/marketplace\/location\/search\/?$/i.test(req.path) ||
        /^\/(?:reddit\/search|tiktok\/user\/following)\/?$/i.test(req.path) ||
        /^\/threads\/(?:profile|user\/posts|post|search(?:\/users)?)\/?$/i.test(req.path) ||
        /^\/amazon\/(?:product|search|storefront)\/?$/i.test(req.path) ||
        /^\/gmaps\/(?:search|reviews)\/?$/i.test(req.path) ||
        /^\/zillow\/(?:search|item)\/?$/i.test(req.path) ||
        /^\/yellowpages\/search\/?$/i.test(req.path) ||
        /^\/trustpilot\/(?:reviews|search)\/?$/i.test(req.path) ||
        /^\/facebook\/adLibrary\/(?:ad(?:\/transcript)?|(?:search|company)\/ads)\/?$/i.test(req.path) ||
        /^\/facebook\/(?:profile(?:\/(?:reels|photos|posts|events))?|group(?:\/posts)?|post(?:\/(?:comments|transcript))?)\/?$/i.test(req.path) || /^\/linkedin\/(?:ads\/search|search\/posts|post(?:\/(?:comments|reactions))?|comment\/(?:replies|reactions)|profile|company(?:\/(?:posts|employees))?)\/?$/i.test(req.path) || /^\/tiktok\/(?:product|shop\/(?:product\/reviews|products|search)|collection\/videos|profile(?:\/(?:videos|region))?|search\/(?:keyword|users)|user\/(?:followers|live)|video(?:\/(?:comments|transcript))?)\/?$/i.test(req.path) || /^\/google\/search\/?$/i.test(req.path) ||
        /^\/reddit\/subreddit\/details\/?$/i.test(req.path) || /^\/youtube\/(?:search|transcript|video(?:\/comments)?|channel(?:\/(?:videos|playlists|lives|community-posts|shorts))?)\/?$/i.test(req.path) ||
        /^\/instagram\/(?:(?:basic-)?profile|post(?:\/comments)?|transcript|search|user\/(?:posts|tagged-posts|highlights))\/?$/i.test(req.path)) {
        res.set('Cache-Control', 'private, no-store');
        return next();
    }
    // We intercept cache_max_age, but we DO NOT remove it from req.query
    // because some upstream providers (like ScrapeCreators) might also need it to save you costs.
    const { cache_max_age } = req.query;
    const maxAgeMs = parseMaxAgeToMs(cache_max_age);

    // If the user didn't ask for a cache, skip this entirely
    if (maxAgeMs === 0) {
        return next();
    }

    // Generate a unique hash for this specific endpoint AND its exact parameters
    const endpointBase = req.path.replace(/\//g, '_');
    // Ensure the order of query params doesn't matter by sorting them
    const sortedParams = Object.keys(req.query)
        .sort()
        .reduce((acc, key) => {
            acc[key] = req.query[key];
            return acc;
        }, {});
    
    const paramString = JSON.stringify(sortedParams);
    const hash = crypto.createHash('md5').update(paramString).digest('hex');
    const cacheKey = `${endpointBase}_${hash}`;

    // 1. Check if we have valid cached data
    const cachedItem = globalCacheStore.get(cacheKey);
    if (cachedItem) {
        const currentAgeMs = Date.now() - cachedItem.time;

        if (currentAgeMs <= maxAgeMs) {
            console.log(`[Cache Hit] Serving cached data for ${cacheKey}`);
            // Return immediately. The actual route code is never executed.
            return res.status(200).json({
                success: true,
                credits_remaining: req.user.credits,
                credits_charged: 0, // Cached results are free
                ...cachedItem.data
            });
        }
        globalCacheStore.delete(cacheKey);
    }

    // 2. Cache miss. Override res.json to capture the output when the route finishes
    const originalJson = res.json;
    
    res.json = function(body) {
        // Only save to cache if the request was successful (200 OK)
        if (res.statusCode === 200 && body && body.success) {
            // Strip out the dynamic billing metadata so it doesn't get hardcoded into the cache
            const { success, credits_remaining, credits_charged, ...dataToCache } = body;
            
            globalCacheStore.set(cacheKey, { time: Date.now(), data: dataToCache });
        }
        
        // Call the original res.json function to actually send the response to the user
        originalJson.call(this, body);
    };

    next();
};

module.exports = { universalCacheMiddleware };
