require('dotenv').config();
const express = require('express');
const redditOrchestrator = require('./src/services/reddit-orchestrator');
const instagramOrchestrator = require('./src/services/instagram-orchestrator');
const sequenzy = require('./src/services/sequenzy');
const { universalCacheMiddleware } = require('./cacheMiddleware');
const axios = require('axios');


const cors = require('cors');
const { createClient } = require('@supabase/supabase-js');
const WebSocket = require('ws');
const { DodoPayments } = require('dodopayments');

// --- IMPORTS ---
const { scrapeSubredditPosts } = require('./src/scrapers/reddit');
const { scrapeSubredditSearch } = require('./src/scrapers/reddit');
const { notifyFailure, notifyProfileFailure } = require('./src/utils/notifier');
const indeedRoutes = require('./src/indeed/indeed-routes');
const linkedinRoutes = require('./src/linkedin/linkedin-routes');

// --- 1. INITIALIZE SUPABASE ---
const supabaseUrl = process.env.SUPABASE_URL;
const supabaseKey = process.env.SUPABASE_SERVICE_ROLE_KEY; 

// Initialize Supabase with the manual WebSocket injected
const supabase = createClient(supabaseUrl, supabaseKey, {
    auth: {
        persistSession: false 
    },
    // DELETE the 'global' block and replace it with this 'realtime' block:
    realtime: {
        transport: WebSocket
    }
});

// --- 2. INITIALIZE DODO PAYMENTS ---
const dodo = new DodoPayments({
    bearerToken: process.env.DODO_PAYMENTS_API_KEY,
    webhookKey: process.env.DODO_PAYMENTS_WEBHOOK_KEY,
    environment: 'live_mode' // Change to 'live_mode' when you launch!
});

// --- INITIALIZE EXPRESS ---
const app = express();
const PORT = process.env.PORT || 3000;

// ==========================================
// ROUTING ORDER CRITICAL
// 1. Webhook (Raw Body)
// 2. Global Parsers (JSON & CORS)
// 3. Checkout & Other Routes
// ==========================================

// Reusable logging function
const logApiRequest = async (req, endpoint, cost, params, statusCode) => {
    console.log(`\n--- 📊 ATTEMPTING TO LOG API CALL ---`);
    console.log(`Endpoint: ${endpoint} | Cost: ${cost} | Status: ${statusCode}`);
    
    if (!req.user) {
        console.error('❌ LOGGING ABORTED: req.user is entirely missing from the request.');
        return;
    }

    if (!req.user.id) {
        console.error('❌ LOGGING ABORTED: req.user exists, but req.user.id is undefined. Check your authMiddleware!');
        return;
    }

    try {
        const { error } = await supabase
            .from('api_logs')
            .insert({
                user_id: req.user.id,
                endpoint: endpoint,
                cost: cost,
                request_params: params,
                status_code: statusCode
            });

        if (error) {
            // 2. Check if Supabase rejected it (usually an RLS error)
            console.error(`❌ SUPABASE INSERT ERROR:`, error);
        } else {
            console.log(`✅ Log successfully inserted into api_logs!`);
        }
    } catch (err) {
        // 3. Catch server crashes (like supabase being undefined)
        console.error('❌ FATAL SERVER ERROR DURING LOGGING:', err);
    }
};

app.post('/api/webhook/dodo', express.raw({ type: 'application/json' }), async (req, res) => {
    try {
        const event = dodo.webhooks.unwrap(req.body, req.headers);
        if (event.type === 'payment.succeeded') {
            const payment = event.data;
            const userId = payment.metadata?.user_id;
            const tier = payment.metadata?.tier;
            const creditsToAdd = tier === 'starter' ? 5500 : tier === 'freelance' ? 20000 : tier === 'business' ? 350000 : 0;
            if (userId && creditsToAdd > 0) {
                const { data: profile } = await supabase.from('profiles').select('credits').eq('id', userId).single();
                if (profile) await supabase.from('profiles').update({ credits: profile.credits + creditsToAdd }).eq('id', userId);
            }
        }
        res.status(200).send('Webhook processed');
    } catch (err) {
        console.error('Webhook Verification Error:', err.message);
        res.status(401).send('Webhook verification failed.');
    }
});

app.use(cors({
    origin: ['https://signalqub.com', 'https://www.signalqub.com', 'http://localhost:5173'],
    methods: ['GET', 'POST', 'OPTIONS'],
    credentials: true
}));
const { publicApiErrors, unexpectedApiError } = require('./src/utils/public-api-errors');
app.use('/v1', publicApiErrors);
app.use(express.json());

const DODO_PRODUCTS = {
    freelance: 'pdt_0Nm64vHyFBNMYQ8psOOvG',
    business: 'pdt_0Nm65NK5dcgDghkgeaYD5',
    starter: 'pdt_0Noa0SXDyHzMb0Ak1Efy1'
};

app.post('/api/checkout', authMiddleware, async (req, res) => {
    try {
        const { tier } = req.body;
        const productId = DODO_PRODUCTS[tier];
        if (!productId) return res.status(400).json({ success: false, error: "Invalid pricing tier selected." });
        const session = await dodo.checkoutSessions.create({
            product_cart: [{ product_id: productId, quantity: 1 }],
            metadata: { user_id: req.user.id, tier },
            return_url: 'https://signalqub.com/dashboard?payment=success'
        });
        res.json({ success: true, url: session.checkout_url });
    } catch (error) {
        console.error("Checkout Error:", error);
        res.status(500).json({ success: false, error: 'Unable to start checkout. Please try again later.' });
    }
});

const mockRedisCache = {};

function formatRedditPosts(rawPostsArray, trim = false) {
    if (!trim) return rawPostsArray;
    return rawPostsArray.map(post => ({
        id: post.id,
        name: post.name,
        subreddit: post.subreddit,
        author: post.author,
        author_fullname: post.author_fullname,
        title: post.title,
        selftext: post.selftext || "",
        score: post.score,
        ups: post.ups,
        upvote_ratio: post.upvote_ratio,
        num_comments: post.num_comments,
        created_utc: post.created_utc,
        url: post.url,
        permalink: post.permalink,
        is_self: post.is_self,
        is_video: post.is_video,
        thumbnail: (post.thumbnail === "self" || post.thumbnail === "default" || post.thumbnail === "") ? null : post.thumbnail
    }));
}
// 2. The NEW Supabase Authentication Middleware
async function authMiddleware(req, res, next) {
    // Support both "x-api-key: sq_live_..." and "Authorization: Bearer sq_live_..." headers
    let apiKey = req.headers['x-api-key'];
    if (!apiKey && req.headers['authorization']) {
        const authHeader = req.headers['authorization'];
        if (authHeader.startsWith('Bearer ')) {
            apiKey = authHeader.substring(7);
        }
    }

    if (!apiKey) {
        return res.status(403).json({ success: false, error: "403 Forbidden: Missing API Key header." });
    }

    try {
        // Fetch user from Supabase using the API key
        const { data: userProfile, error } = await supabase
            .from('profiles')
            .select('*')
            .eq('api_key', apiKey)
            .single();

        if (error || !userProfile) {
            return res.status(403).json({ success: false, error: "403 Forbidden: Invalid API Key." });
        }

        if (userProfile.credits <= 0) {
            if (/^\/facebook\/marketplace\/location\/search\/?$/i.test(req.path) ||
                /^\/reddit\/subreddit\/details\/?$/i.test(req.path) || /^\/youtube\/(?:video|channel(?:\/(?:videos|playlists|lives|community-posts|shorts))?)\/?$/i.test(req.path)) {
                await logApiRequest({ user: { id: userProfile.id } }, '/v1' + req.path.toLowerCase().replace(/\/$/, ''), 0, {}, 403);
                return res.status(403).json({ success: false, credits_charged: 0,
                    error: 'Insufficient credits. This request requires 1 credit.' });
            }
            return res.status(403).json({ success: false, error: "403 Forbidden: Insufficient credits." });
        }

        // Create the user object for the request
        req.user = {
            id: userProfile.id,
            email: userProfile.email,
            api_key: userProfile.api_key,
            firstName: userProfile.first_name || userProfile.firstName || undefined
        };

        let lastResponseBody;
        const originalJson = res.json.bind(res);
        res.json = body => {
            lastResponseBody = body;
            return originalJson(body);
        };
        res.on('finish', () => {
            sequenzy.trackSuccessfulApiCall(req.user, req, res.statusCode, lastResponseBody, supabase);

            if (!res.locals.profileLogged && req.path.startsWith('/v1/') && res.statusCode === 200 && lastResponseBody?.success && lastResponseBody.credits_charged === 0) {
                supabase.from('api_logs')
                    .insert([{ user_id: req.user.id, cost: 0 }])
                    .then(({error}) => { if (error) console.error("DB Zero-cost API log failed:", error); });
            }
        });

        // --- THE MAGIC TRICK ---
        // This intercepts `req.user.credits -= 1` in your endpoints 
        // and automatically syncs the new balance to the database!
        // --- THE MAGIC TRICK (Upgraded for Graphs) ---
        let currentCredits = userProfile.credits;
        Object.defineProperty(req.user, 'credits', {
            get: function() { return currentCredits; },
            set: function(newVal) {
                const cost = currentCredits - newVal; // Calculate credits spent
                const crossedDepletionThreshold = currentCredits > 200 && newVal <= 200;
                currentCredits = newVal;
                
                // 1. Deduct from balance
                supabase.from('profiles')
                    .update({ credits: newVal })
                    .eq('id', userProfile.id)
                    .then(({error}) => { if (error) console.error("DB Credit sync failed:", error); });
                
                // 2. Log it to the graph ledger! (Only if they actually spent credits)
                if (cost > 0) {
                    supabase.from('api_logs')
                        .insert([{ user_id: userProfile.id, cost: cost }])
                        .then(({error}) => { if (error) console.error("DB Log sync failed:", error); });
                }

                if (crossedDepletionThreshold) {
                    sequenzy.trackCreditDepletion(req.user, newVal);
                }
            }
        });

        next();
    } catch (err) {
        console.error("Auth Middleware Error:", err);
        return res.status(500).json({ success: false, error: "Internal Server Error verifying API key." });
    }
}

app.use('/v1', authMiddleware);
// Apply the global cache middleware to all routes under '/v1'
app.use('/v1', universalCacheMiddleware);
app.use('/v1/indeed', indeedRoutes(logApiRequest));
app.use('/v1/linkedin', linkedinRoutes(logApiRequest));

// --- 2. UPDATED EXPRESS ROUTE ---
app.get('/v1/reddit/subreddit/posts', authMiddleware, async (req, res) => {
    const rawInput = req.query.subreddit || req.query.name;
    const sort = req.query.sort || 'hot';
    const timeframe = req.query.timeframe || 'all';
    const cursor = req.query.cursor || req.query.after || null; 
    const limit = parseInt(req.query.limit, 10) || 100; 
    const trim = req.query.trim === 'true';

    if (!rawInput) {
        return res.status(400).json({
            success: false,
            error: "400 Bad Request: Missing required parameter 'subreddit' or 'name'"
        });
    }

    let cleanSubreddit = rawInput.trim().split('?')[0].replace(/\/$/, '');
    if (cleanSubreddit.includes('reddit.com/r/')) {
        cleanSubreddit = cleanSubreddit.split('reddit.com/r/')[1].split('/')[0];
    } else if (cleanSubreddit.startsWith('r/')) {
        cleanSubreddit = cleanSubreddit.replace(/^r\//, '');
    }

    const costPerRequest = 1;

    if (req.user.credits < costPerRequest) {
        return res.status(403).json({
            success: false,
            error: `403 Forbidden: Insufficient credits. This request requires ${costPerRequest} credit(s).`
        });
    }

    let postsData = null;
    let nextCursor = null;
    let primaryErrorMsg = "";

    try {
        // --- PRIMARY ATTEMPT: GetAnyAPI ---
        const getAnyApiKey = process.env.GETANYAPI_KEY;
        if (!getAnyApiKey) throw new Error("Missing primary API key");

        const getAnyApiBody = {
            subreddit: cleanSubreddit,
            sort: sort,
            limit: limit
        };
        
        if (sort === 'top') {
            getAnyApiBody.timeframe = timeframe;
        }
        if (cursor) {
            getAnyApiBody.cursor = cursor;
        }

        const primaryResponse = await fetch('https://api.getanyapi.com/v1/run/reddit.subreddit_posts', {
            method: 'POST',
            headers: {
                'Authorization': `Bearer ${getAnyApiKey}`,
                'Content-Type': 'application/json'
            },
            body: JSON.stringify(getAnyApiBody),
            signal: AbortSignal.timeout(8000)
        });

        if (!primaryResponse.ok) {
            throw new Error(`HTTP ${primaryResponse.status}`);
        }

        const primaryData = await primaryResponse.json();

        if (primaryData.output && primaryData.output.found) {
            postsData = primaryData.output.data.posts;
            nextCursor = primaryData.output.data.nextCursor;
        } else {
            throw new Error("404 Not Found");
        }

    } catch (primaryError) {
        primaryErrorMsg = primaryError.message;
        
        // --- FALLBACK ATTEMPT: ScrapeCreators ---
        try {
            const upstreamApiKey = process.env.SCRAPE_CREATORS_API_KEY;
            if (!upstreamApiKey) throw new Error("Missing fallback API key");

            const targetUrl = new URL('https://api.scrapecreators.com/v1/reddit/subreddit/posts');
            targetUrl.searchParams.append('subreddit', cleanSubreddit);
            targetUrl.searchParams.append('sort', sort);
            if (timeframe && sort === 'top') targetUrl.searchParams.append('timeframe', timeframe);
            if (cursor) targetUrl.searchParams.append('cursor', cursor);
            targetUrl.searchParams.append('limit', limit);

            const fallbackResponse = await fetch(targetUrl.toString(), {
                method: 'GET',
                headers: {
                    'x-api-key': upstreamApiKey,
                    'Content-Type': 'application/json'
                },
                signal: AbortSignal.timeout(12000)
            });

            const fallbackPayload = await fallbackResponse.json();

            if (!fallbackResponse.ok || fallbackPayload.success === false) {
                const apiErr = fallbackPayload.error ? fallbackPayload.error.toLowerCase() : "";
                if (fallbackResponse.status === 404 || apiErr.includes('not found')) {
                    throw new Error("404 Not Found");
                }
                throw new Error(fallbackPayload.error || `HTTP ${fallbackResponse.status}`);
            }

            postsData = fallbackPayload.posts;
            nextCursor = fallbackPayload.next_cursor;

        } catch (fallbackError) {
            const isTimeout = fallbackError.name === 'TimeoutError' || primaryError.name === 'TimeoutError';
            const isNotFound = fallbackError.message.includes('404') || primaryErrorMsg.includes('404');
            
            let statusCode = 500;
            let clientErrorMsg = "Internal Server Error: Failed to extract posts at this time.";

            if (isNotFound) {
                statusCode = 404;
                clientErrorMsg = "404 Not Found: The requested subreddit does not exist, is banned, or is private.";
            } else if (isTimeout) {
                statusCode = 504;
                clientErrorMsg = "504 Gateway Timeout: Data extraction took too long to complete. Please try again.";
            }

            if (typeof notifyFailure === 'function') {
                notifyFailure({
                    endpoint: '/v1/reddit/subreddit/posts',
                    params: { subreddit: cleanSubreddit, sort, timeframe, cursor, limit, trim },
                    statusCode: statusCode,
                    errorMsg: `Primary: ${primaryErrorMsg} | Fallback: ${fallbackError.message}`
                });
            }

            // [NEW] 1. LOG THE FAILURE (Cost = 0)
            await logApiRequest(req, '/v1/reddit/subreddit/posts', 0, { subreddit: cleanSubreddit, sort, timeframe, cursor, limit, trim }, statusCode);

            return res.status(statusCode).json({
                success: false,
                error: clientErrorMsg
            });
        }
    }

    const formattedPosts = formatRedditPosts(postsData, trim);

    req.user.credits -= costPerRequest;

    // [NEW] 2. LOG THE SUCCESS (Cost = 1)
    await logApiRequest(req, '/v1/reddit/subreddit/posts', costPerRequest, { subreddit: cleanSubreddit, sort, timeframe, cursor, limit, trim }, 200);

    return res.status(200).json({
        success: true,
        credits_remaining: req.user.credits,
        credits_charged: costPerRequest,
        posts: formattedPosts,
        next_cursor: nextCursor
    });
});


app.get('/v1/reddit/subreddit/search', authMiddleware, async (req, res) => {
    const rawInput = req.query.subreddit || req.query.name;
    const query = req.query.q || req.query.query;
    const sort = req.query.sort || 'relevance';
    const timeframe = req.query.timeframe || 'all';
    const cursor = req.query.cursor || req.query.after || null;
    const limit = parseInt(req.query.limit, 10) || 100;

    if (!rawInput || !query) {
        return res.status(400).json({
            success: false,
            error: "400 Bad Request: Missing required parameters 'subreddit' and 'q' (or 'query')"
        });
    }

    let cleanSubreddit = rawInput.trim().split('?')[0].replace(/\/$/, '');
    if (cleanSubreddit.includes('reddit.com/r/')) {
        cleanSubreddit = cleanSubreddit.split('reddit.com/r/')[1].split('/')[0];
    } else if (cleanSubreddit.startsWith('r/')) {
        cleanSubreddit = cleanSubreddit.replace(/^r\//, '');
    }

    const costPerRequest = 1;

    if (req.user.credits < costPerRequest) {
        return res.status(403).json({
            success: false,
            error: `403 Forbidden: Insufficient credits. This request requires ${costPerRequest} credit(s).`
        });
    }

    let upstreamPayload = null;
    let primaryErrorMsg = "";

    try {
        // --- PRIMARY ATTEMPT: GetAnyAPI ---
        const getAnyApiKey = process.env.GETANYAPI_KEY;
        if (!getAnyApiKey) throw new Error("Missing primary API key");

        const getAnyApiBody = {
            subreddit: cleanSubreddit,
            query: query,
            sort: sort,
            timeframe: timeframe
        };
        
        if (cursor) {
            getAnyApiBody.cursor = cursor;
        }

        const primaryResponse = await fetch('https://api.getanyapi.com/v1/run/reddit.subreddit_search', {
            method: 'POST',
            headers: {
                'Authorization': `Bearer ${getAnyApiKey}`,
                'Content-Type': 'application/json'
            },
            body: JSON.stringify(getAnyApiBody),
            signal: AbortSignal.timeout(8000)
        });

        if (!primaryResponse.ok) {
            throw new Error(`HTTP ${primaryResponse.status}`);
        }

        const primaryData = await primaryResponse.json();

        if (primaryData.output && primaryData.output.found) {
            const data = primaryData.output.data;
            
            upstreamPayload = {
                cursor: data.nextCursor || null,
                posts: data.posts || [],
                comments: data.comments || [],
                media: data.media || []
            };
        } else {
            throw new Error("404 Not Found");
        }

    } catch (primaryError) {
        primaryErrorMsg = primaryError.message;
        
        // --- FALLBACK ATTEMPT: ScrapeCreators ---
        try {
            const upstreamApiKey = process.env.SCRAPE_CREATORS_API_KEY;
            if (!upstreamApiKey) throw new Error("Missing fallback API key");

            const targetUrl = new URL('https://api.scrapecreators.com/v1/reddit/subreddit/search');
            targetUrl.searchParams.append('subreddit', cleanSubreddit);
            targetUrl.searchParams.append('query', query);
            targetUrl.searchParams.append('sort', sort);
            targetUrl.searchParams.append('timeframe', timeframe);
            
            if (cursor) {
                targetUrl.searchParams.append('cursor', cursor);
            }

            const fallbackResponse = await fetch(targetUrl.toString(), {
                method: 'GET',
                headers: {
                    'x-api-key': upstreamApiKey,
                    'Content-Type': 'application/json'
                },
                signal: AbortSignal.timeout(12000)
            });

            const fallbackPayload = await fallbackResponse.json();

            if (!fallbackResponse.ok || fallbackPayload.success === false) {
                const apiErr = fallbackPayload.error ? fallbackPayload.error.toLowerCase() : "";
                if (fallbackResponse.status === 404 || apiErr.includes('not found')) {
                    throw new Error("404 Not Found");
                }
                throw new Error(fallbackPayload.error || `HTTP ${fallbackResponse.status}`);
            }

            upstreamPayload = {
                cursor: fallbackPayload.cursor || null,
                posts: fallbackPayload.posts || [],
                comments: fallbackPayload.comments || [],
                media: fallbackPayload.media || []
            };

        } catch (fallbackError) {
            const isTimeout = fallbackError.name === 'TimeoutError' || primaryError.name === 'TimeoutError';
            const isNotFound = fallbackError.message.includes('404') || primaryErrorMsg.includes('404');
            
            let statusCode = 500;
            let clientErrorMsg = "Internal Server Error: Failed to execute search at this time.";

            if (isNotFound) {
                statusCode = 404;
                clientErrorMsg = "404 Not Found: The requested subreddit does not exist or cannot be searched.";
            } else if (isTimeout) {
                statusCode = 504;
                clientErrorMsg = "504 Gateway Timeout: The search query took too long to complete. Please try again.";
            }

            if (typeof notifyFailure === 'function') {
                notifyFailure({
                    endpoint: '/v1/reddit/subreddit/search',
                    params: { subreddit: cleanSubreddit, query, sort, timeframe, cursor, limit },
                    statusCode: statusCode,
                    errorMsg: `Primary: ${primaryErrorMsg} | Fallback: ${fallbackError.message}`
                });
            }

            // [NEW] 1. LOG THE FAILURE (Cost = 0)
            await logApiRequest(req, '/v1/reddit/subreddit/search', 0, { subreddit: cleanSubreddit, query, sort, timeframe, cursor, limit }, statusCode);

            return res.status(statusCode).json({
                success: false,
                error: clientErrorMsg
            });
        }
    }

    const responseData = {
        cursor: upstreamPayload.cursor,
        posts: upstreamPayload.posts,
        comments: upstreamPayload.comments,
        media: upstreamPayload.media
    };
    
    req.user.credits -= costPerRequest;

    // [NEW] 2. LOG THE SUCCESS (Cost = 1)
    await logApiRequest(req, '/v1/reddit/subreddit/search', costPerRequest, { subreddit: cleanSubreddit, query, sort, timeframe, cursor, limit }, 200);

    return res.status(200).json({
        success: true,
        credits_remaining: req.user.credits,
        credits_charged: costPerRequest,
        cursor: responseData.cursor,
        ...responseData 
    });
});

const { scrapePostComments } = require('./src/scrapers/reddit');

// --- ENDPOINT 4: POST COMMENTS (1 CREDIT) ---
// --- 3. UPDATED EXPRESS ROUTE ---
app.get('/v1/reddit/post/comments', authMiddleware, async (req, res) => {
    const postUrl = req.query.url || req.query.permalink;
    
    // Support 'after' for legacy consumers, but strictly use 'cursor' going forward
    const cursor = req.query.cursor || req.query.after || null;
    const trim = req.query.trim === 'true';
    
    if (!postUrl) {
        return res.status(400).json({
            success: false,
            error: "400 Bad Request: Missing required parameter 'url'"
        });
    }

    if (!postUrl.includes('reddit.com/r/') || !postUrl.includes('/comments/')) {
        return res.status(400).json({
            success: false,
            error: "400 Bad Request: Invalid Reddit post URL"
        });
    }

    const costPerRequest = 1;

    if (req.user.credits < costPerRequest) {
        return res.status(403).json({
            success: false,
            error: `403 Forbidden: Insufficient credits. This request requires ${costPerRequest} credit(s).`
        });
    }

    let upstreamPayload = { comments: [] };
    let primaryErrorMsg = "";

    try {
        // --- PRIMARY ATTEMPT: GetAnyAPI ---
        const getAnyApiKey = process.env.GETANYAPI_KEY;
        if (!getAnyApiKey) throw new Error("Missing primary API key");

        const getAnyApiBody = {
            url: postUrl
        };
        
        if (cursor) {
            getAnyApiBody.cursor = cursor;
        }

        const primaryResponse = await fetch('https://api.getanyapi.com/v1/run/reddit.post_comments', {
            method: 'POST',
            headers: {
                'Authorization': `Bearer ${getAnyApiKey}`,
                'Content-Type': 'application/json'
            },
            body: JSON.stringify(getAnyApiBody),
            signal: AbortSignal.timeout(8000)
        });

        if (!primaryResponse.ok) {
            throw new Error(`HTTP ${primaryResponse.status}`);
        }

        const primaryData = await primaryResponse.json();

        if (primaryData.output && primaryData.output.found) {
            const data = primaryData.output.data;
            
            const moreObject = data.nextCursor ? { id: data.nextCursor } : null;
            
            upstreamPayload = {
                more: moreObject,
                post: null, 
                comments: data.comments || [],
                cursor: data.nextCursor || null
            };
        } else {
            throw new Error("404 Not Found");
        }

    } catch (primaryError) {
        primaryErrorMsg = primaryError.message;
        
        // --- FALLBACK ATTEMPT: ScrapeCreators ---
        try {
            const upstreamApiKey = process.env.SCRAPE_CREATORS_API_KEY;
            if (!upstreamApiKey) throw new Error("Missing fallback API key");

            const targetUrl = new URL('https://api.scrapecreators.com/v1/reddit/post/comments');
            targetUrl.searchParams.append('url', postUrl);
            
            if (cursor) {
                targetUrl.searchParams.append('cursor', cursor);
            }
            if (trim) {
                targetUrl.searchParams.append('trim', 'true');
            }

            const fallbackResponse = await fetch(targetUrl.toString(), {
                method: 'GET',
                headers: {
                    'x-api-key': upstreamApiKey,
                    'Content-Type': 'application/json'
                },
                signal: AbortSignal.timeout(12000)
            });

            const fallbackPayload = await fallbackResponse.json();

            if (!fallbackResponse.ok || fallbackPayload.success === false) {
                const apiErr = fallbackPayload.error ? fallbackPayload.error.toLowerCase() : "";
                if (fallbackResponse.status === 404 || apiErr.includes('not found') || apiErr.includes('invalid url')) {
                    throw new Error("404 Not Found");
                }
                throw new Error(fallbackPayload.error || `HTTP ${fallbackResponse.status}`);
            }

            upstreamPayload = {
                more: fallbackPayload.more || null,
                post: fallbackPayload.post || null,
                comments: fallbackPayload.comments || [],
                cursor: fallbackPayload.cursor || null
            };

        } catch (fallbackError) {
            const isTimeout = fallbackError.name === 'TimeoutError' || primaryError.name === 'TimeoutError';
            const isNotFound = fallbackError.message.includes('404') || primaryErrorMsg.includes('404');
            
            let statusCode = 500;
            let clientErrorMsg = "Internal Server Error: Failed to extract comments at this time.";

            if (isNotFound) {
                statusCode = 404;
                clientErrorMsg = "404 Not Found: The requested post does not exist, was deleted, or the URL is invalid.";
            } else if (isTimeout) {
                statusCode = 504;
                clientErrorMsg = "504 Gateway Timeout: Data extraction took too long to complete. Please try again.";
            }

            if (typeof notifyFailure === 'function') {
                notifyFailure({
                    endpoint: '/v1/reddit/post/comments',
                    params: { postUrl, cursor, trim },
                    statusCode: statusCode,
                    errorMsg: `Primary: ${primaryErrorMsg} | Fallback: ${fallbackError.message}`
                });
            }

            // [NEW] 1. LOG THE FAILURE (Cost = 0)
            await logApiRequest(req, '/v1/reddit/post/comments', 0, { url: postUrl, cursor, trim }, statusCode);

            return res.status(statusCode).json({
                success: false,
                error: clientErrorMsg
            });
        }
    }

    const activeCursor = upstreamPayload.cursor || (upstreamPayload.more ? upstreamPayload.more.id : null);

    req.user.credits -= costPerRequest;

    // [NEW] 2. LOG THE SUCCESS (Cost = 1)
    await logApiRequest(req, '/v1/reddit/post/comments', costPerRequest, { url: postUrl, cursor, trim }, 200);

    return res.status(200).json({
        success: true,
        credits_remaining: req.user.credits,
        credits_charged: costPerRequest,
        cursor: activeCursor,
        more: upstreamPayload.more,
        post: upstreamPayload.post,
        comments: upstreamPayload.comments
    });
});



const { scrapeInstagramProfile } = require('./src/scrapers/instagram');

const { getBasicProfile } = require('./src/services/instagram-basic-profile');
const { validHandle } = require('./src/scrapers/instagram-basic-browser');
const { ProfileBusyError } = require('./src/services/instagram-capacity');
const { createProfileDebit } = require('./src/services/instagram-profile-credits');
const chargeProfile = createProfileDebit(supabase);
app.get('/v1/reddit/search', require('./src/reddit/search').redditSearch({ logApiRequest, chargeProfile, sequenzy }));
app.get('/v1/reddit/subreddit/details', require('./src/reddit/details').details({ logApiRequest, chargeProfile, sequenzy }));
const instagramCacheAges = new Set(['1d', '3d', '7d', '14d', '30d']);

// /v1 already runs authMiddleware before the cache and endpoint handlers.
app.get('/v1/instagram/basic-profile', async (req, res) => {
    const handle = typeof req.query.handle === 'string' ? req.query.handle.trim().replace(/^@/, '') : '';
    if (req.query.handle !== undefined && !validHandle(handle)) {
        return res.status(400).json({ success: false, error: 'Invalid Instagram handle.' });
    }
    const userId = typeof req.query.userId === 'string' ? req.query.userId.trim() : '';
    const cacheMaxAge = req.query.cache_max_age;

    if (!userId) {
        return res.status(400).json({
            success: false,
            error: "400 Bad Request: Missing required parameter 'userId'."
        });
    }

    if (!/^[1-9][0-9]{0,19}$/.test(userId)) {
        return res.status(400).json({ success: false, error: 'Expected a positive numeric Instagram userId.' });
    }

    if (cacheMaxAge !== undefined && !instagramCacheAges.has(cacheMaxAge)) {
        return res.status(400).json({
            success: false,
            error: "400 Bad Request: 'cache_max_age' must be one of 1d, 3d, 7d, 14d, or 30d."
        });
    }

    const costPerRequest = 1;

    if (req.user.credits < costPerRequest) {
        return res.status(403).json({
            success: false,
            error: `403 Forbidden: Insufficient credits. This request requires ${costPerRequest} credit.`
        });
    }

    try {
        let remaining = req.user.credits;
        const { credits_charged: creditsCharged, ...profileData } = await getBasicProfile(
            userId, cacheMaxAge, handle, async cost => {
                remaining = await chargeProfile(req.user, cost);
                if (remaining === 200) sequenzy.trackCreditDepletion(req.user, remaining);
            }
        );

        res.locals.profileLogged = true;
        await logApiRequest(req, '/v1/instagram/basic-profile', creditsCharged, { userId, cache_max_age: cacheMaxAge }, 200);

        return res.status(200).json({
            success: true,
            credits_remaining: remaining,
            credits_charged: creditsCharged,
            ...profileData
        });
    } catch (error) {
        if (error instanceof ProfileBusyError) {
            notifyProfileFailure({ stage: 'Queue', userId, statusCode: 503, errorMsg: error.message });
            return res.set('Retry-After', '5').status(503).json({
                success: false, credits_charged: 0, error: error.message
            });
        }
        const statusCode = error.name === 'TimeoutError'
            ? 504
            : ([400, 403, 404, 422, 429, 502, 504].includes(error.statusCode) ? error.statusCode : 500);

        const errorMessage = statusCode === 403 && error.message === 'Insufficient credits.'
            ? 'Insufficient credits.' : statusCode === 404 ? 'Instagram profile not found.'
            : 'Unable to retrieve Instagram profile.';

        if (statusCode !== 404 && (statusCode !== 403 || error.message !== 'Insufficient credits.')) {
            notifyProfileFailure({
                stage: 'Endpoint', userId, statusCode,
                errorMsg: 'Basic profile request failed after lookup or credit processing.'
            });
        }

        // [NEW] LOG FAILURE (Cost = 0)
        await logApiRequest(req, '/v1/instagram/basic-profile', 0, { userId, cache_max_age: cacheMaxAge }, statusCode);

        return res.status(statusCode).json({
            success: false,
            credits_charged: 0, error: errorMessage
        });
    }
});

const { getProfile } = require('./src/services/instagram-full-profile');
const { parseHandle } = require('./src/scrapers/instagram-full-profile');

app.get('/v1/instagram/profile', async (req, res) => {
    const handle = parseHandle(req.query.username || req.query.user || req.query.handle);
    const trim = req.query.trim === 'true';
    const age = req.query.cache_max_age;
    if (!handle) return res.status(400).json({ success: false, error: 'Expected an Instagram handle or profile URL.' });
    if (age !== undefined && !instagramCacheAges.has(age)) {
        return res.status(400).json({ success: false, error: 'Invalid cache_max_age.' });
    }
    if (req.user.credits < 1) return res.status(403).json({ success: false, error: 'Insufficient credits.' });

    const params = { handle, trim, cache_max_age: age };
    const endpoint = '/v1/instagram/profile';
    try {
        let remaining = req.user.credits;
        const result = await getProfile(handle, trim, age, async cost => {
            remaining = await chargeProfile(req.user, cost);
            if (remaining === 200) sequenzy.trackCreditDepletion(req.user, remaining);
        });
        res.locals.profileLogged = true;
        await logApiRequest(req, endpoint, result.credits_charged, params, 200);
        return res.status(200).json({ success: true, credits_remaining: remaining, ...result });
    } catch (error) {
        const busy = error instanceof ProfileBusyError;
        const statusCode = busy ? 503 : error.name === 'TimeoutError' ? 504 : error.statusCode || 500;
        const errorMsg = busy ? error.message : statusCode === 403 ? 'Insufficient credits.' :
            statusCode === 404 ? 'Instagram profile not found.' : 'Unable to retrieve Instagram profile.';
        if (statusCode >= 500) notifyProfileFailure({
            stage: busy ? 'Queue' : 'Endpoint', handle, statusCode, errorMsg
        });
        if (busy) res.set('Retry-After', '5');
        else await logApiRequest(req, endpoint, 0, params, statusCode);
        return res.status(statusCode).json({ success: false, credits_charged: 0, error: errorMsg });
    }
});

const { getUserPosts } = require('./src/services/instagram-user-posts');

app.get('/v1/instagram/user/posts', async (req, res) => {
    const handle = parseHandle(req.query.handle || req.query.username);
    const cursor = req.query.next_max_id || req.query.cursor || null;
    const trim = req.query.trim === 'true';
    const age = req.query.cache_max_age;
    if (!handle) return res.status(400).json({ success: false, error: 'Expected an Instagram handle or profile URL.' });
    if (cursor !== null && (typeof cursor !== 'string' || cursor.length > 4096 || !cursor.trim())) {
        return res.status(400).json({ success: false, error: 'Invalid posts cursor.' });
    }
    if (age !== undefined && !instagramCacheAges.has(age)) {
        return res.status(400).json({ success: false, error: 'Invalid cache_max_age.' });
    }
    if (req.user.credits < 1) return res.status(403).json({ success: false, error: 'Insufficient credits.' });

    const endpoint = '/v1/instagram/user/posts';
    const params = { handle, paginated: !!cursor, trim, cache_max_age: age };
    const maxAgeMs = age ? parseInt(age, 10) * 86400000 : undefined;
    try {
        let remaining = req.user.credits;
        const result = await getUserPosts(handle, trim, cursor, maxAgeMs, async cost => {
            remaining = await chargeProfile(req.user, cost);
            if (remaining === 200) sequenzy.trackCreditDepletion(req.user, remaining);
        });
        res.locals.profileLogged = true;
        await logApiRequest(req, endpoint, result.credits_charged, params, 200);
        return res.status(200).json({ success: true, credits_remaining: remaining, ...result });
    } catch (error) {
        const busy = error instanceof ProfileBusyError;
        const statusCode = busy ? 503 : error.name === 'TimeoutError' ? 504 : error.statusCode || 500;
        const errorMsg = busy || [400, 403, 404, 409].includes(statusCode)
            ? error.message : 'Unable to retrieve Instagram posts.';
        if (statusCode >= 500) notifyProfileFailure({
            stage: busy ? 'Queue' : 'Endpoint', posts: true, handle, statusCode, errorMsg
        });
        if (busy) res.set('Retry-After', '5');
        else await logApiRequest(req, endpoint, 0, params, statusCode);
        return res.status(statusCode).json({ success: false, credits_charged: 0, error: errorMsg });
    }
});

const { getHighlights } = require('./src/services/instagram-highlights');

app.get('/v1/instagram/user/highlights', async (req, res) => {
    const rawHandle = req.query.handle ?? req.query.username;
    const handle = parseHandle(rawHandle);
    const userId = req.query.user_id;
    const age = req.query.cache_max_age;
    if ((!handle && rawHandle !== undefined) || (!handle && !userId) ||
        (userId !== undefined && (typeof userId !== 'string' || !/^[1-9]\d{0,19}$/.test(userId)))) {
        return res.status(400).json({ success: false, error: 'Expected a valid user_id, handle or Instagram profile URL.' });
    }
    if (age !== undefined && !instagramCacheAges.has(age)) {
        return res.status(400).json({ success: false, error: 'Invalid cache_max_age.' });
    }
    if (req.user.credits < 1) return res.status(403).json({ success: false, error: 'Insufficient credits.' });

    const endpoint = '/v1/instagram/user/highlights';
    const params = { user_id: userId, handle, cache_max_age: age };
    try {
        let remaining = req.user.credits;
        const result = await getHighlights(handle, userId, age, async cost => {
            remaining = await chargeProfile(req.user, cost);
            if (remaining === 200) sequenzy.trackCreditDepletion(req.user, remaining);
        });
        res.locals.profileLogged = true;
        await logApiRequest(req, endpoint, result.credits_charged, params, 200);
        return res.status(200).json({ success: true, credits_remaining: remaining, ...result });
    } catch (error) {
        const busy = error instanceof ProfileBusyError;
        const statusCode = busy ? 503 : error.name === 'TimeoutError' ? 504 : error.statusCode || 500;
        const errorMsg = busy || [400, 403, 404, 409].includes(statusCode)
            ? error.message : 'Unable to retrieve Instagram highlights.';
        if (statusCode >= 500) notifyProfileFailure({
            stage: busy ? 'Queue' : 'Endpoint', highlights: true, handle, userId, statusCode, errorMsg
        });
        if (busy) res.set('Retry-After', '5');
        await logApiRequest(req, endpoint, 0, params, statusCode);
        return res.status(statusCode).json({ success: false, credits_charged: 0, error: errorMsg });
    }
});

const { parseShortcode } = require('./src/scrapers/instagram-post');
const { postDetails } = require('./src/instagram/post');

app.get('/v1/instagram/post', postDetails({ instagramCacheAges, chargeProfile, sequenzy, logApiRequest }));

const { getTranscript } = require('./src/services/instagram-transcript');

app.get('/v1/instagram/transcript', async (req, res) => {
    const shortcode = parseShortcode(req.query.shortcode);
    const { cache_max_age } = req.query;
    const badRequest = error => res.status(400).json({ success: false, credits_charged: 0, error });
    if (!shortcode) return badRequest('Expected a shortcode or Instagram post URL.');
    if (cache_max_age !== undefined && !instagramCacheAges.has(cache_max_age)) {
        return badRequest('Invalid cache_max_age.');
    }
    if (req.user.credits < 1) {
        return res.status(403).json({ success: false, credits_charged: 0, error: 'Insufficient credits.' });
    }

    const endpoint = '/v1/instagram/transcript';
    const params = { shortcode, cache_max_age };
    try {
        let remaining = req.user.credits;
        const result = await getTranscript(params, async cost => {
            remaining = await chargeProfile(req.user, cost);
            if (remaining === 200) sequenzy.trackCreditDepletion(req.user, remaining);
        });
        res.locals.profileLogged = true;
        await logApiRequest(req, endpoint, result.credits_charged, params, 200);
        return res.status(200).json({ success: true, status: 'success', credits_remaining: remaining, ...result });
    } catch (error) {
        const busy = error instanceof ProfileBusyError;
        const statusCode = busy ? 503 : error.name === 'TimeoutError' ? 504 : error.statusCode || 500;
        const errorMsg = busy ? error.message : statusCode === 422 ? 'No transcribable video found.' : statusCode === 404 ? 'Instagram post unavailable.' :
            statusCode === 429 ? 'Rate limit exceeded. Please retry later.' :
            statusCode === 403 && error.message === 'Insufficient credits.' ? error.message :
            'Unable to retrieve Instagram transcript.';
        if (busy) res.set('Retry-After', '5');
        if (statusCode >= 500 || statusCode === 429 || statusCode === 401 ||
            (statusCode === 403 && errorMsg !== 'Insufficient credits.')) {
            notifyProfileFailure({ transcript: true, stage: busy ? 'Queue' : 'Endpoint', shortcode, statusCode, errorMsg });
        }
        await logApiRequest(req, endpoint, 0, params, statusCode);
        return res.status(statusCode).json({ success: false, credits_charged: 0, error: errorMsg });
    }
});

const { searchQuery } = require('./src/scrapers/instagram-search');
const { getInstagramSearch } = require('./src/services/instagram-search');

app.get('/v1/instagram/search', async (req, res) => {
    const input = searchQuery(req.query.q || req.query.query);
    const age = req.query.cache_max_age;
    const fail = (status, error) => res.status(status).json({ success: false, error, credits_charged: 0 });
    if (!input) return fail(400, 'Provide a non-empty search term using q or query.');
    if (age !== undefined && !instagramCacheAges.has(age)) return fail(400, 'Invalid cache_max_age.');
    if (req.user.credits < 1) return fail(403, 'Insufficient credits. This request requires 1 credit.');

    const endpoint = '/v1/instagram/search';
    const params = { profile_url: !!input.handle, cache_max_age: age };
    try {
        let remaining = req.user.credits;
        const result = await getInstagramSearch({ ...input, cache_max_age: age }, async cost => {
            remaining = await chargeProfile(req.user, cost);
            if (remaining === 200) sequenzy.trackCreditDepletion(req.user, remaining);
        }, req.user.credits);
        res.locals.profileLogged = true;
        await logApiRequest(req, endpoint, result.credits_charged, params, 200);
        return res.status(200).json({ success: true, credits_remaining: remaining, ...result });
    } catch (error) {
        const busy = error instanceof ProfileBusyError;
        const statusCode = busy ? 503 : error.name === 'TimeoutError' ? 504 : error.statusCode || 500;
        const errorMsg = statusCode === 403 ? 'Insufficient credits.' : 'Unable to complete the search.';
        if (busy) res.set('Retry-After', '5');
        if (statusCode >= 500 || statusCode === 429) notifyProfileFailure({
            stage: busy ? 'Queue' : 'Endpoint', search: true, statusCode, errorMsg
        });
        await logApiRequest(req, endpoint, 0, params, statusCode);
        return fail(statusCode, errorMsg);
    }
});

// --- EXPRESS ROUTE: INSTAGRAM TAGGED POSTS ---
const { validTaggedCursor } = require('./src/scrapers/instagram-tagged-posts');
const { getTaggedPosts } = require('./src/services/instagram-tagged-posts');

app.get('/v1/instagram/user/tagged-posts', async (req, res) => {
    const userId = typeof req.query.user_id === 'string' ? req.query.user_id.trim() : '';
    const { cursor, cache_max_age: age } = req.query;
    const fail = (status, error) => res.status(status).json({ success: false, error, credits_charged: 0 });
    if (!/^[1-9]\d{0,19}$/.test(userId)) {
        return fail(400, 'Provide user_id as a positive numeric Instagram user ID.');
    }
    if (cursor !== undefined && !validTaggedCursor(cursor)) {
        return fail(400, 'Use the cursor from the previous page, or omit cursor to start over.');
    }
    if (age !== undefined && !instagramCacheAges.has(age)) return fail(400, 'Invalid cache_max_age.');
    const insufficient = 'Insufficient credits. This request requires 1 credit.';
    if (req.user.credits < 1) return fail(403, insufficient);

    const endpoint = '/v1/instagram/user/tagged-posts';
    const params = { user_id: userId, paginated: !!cursor, cache_max_age: age };
    try {
        let remaining = req.user.credits;
        const result = await getTaggedPosts({ userId, cursor, cache_max_age: age }, async cost => {
            remaining = await chargeProfile(req.user, cost);
            if (remaining === 200) sequenzy.trackCreditDepletion(req.user, remaining);
        }, req.user.credits);
        res.locals.profileLogged = true;
        await logApiRequest(req, endpoint, result.credits_charged, params, 200);
        return res.status(200).json({ success: true, credits_remaining: remaining, ...result });
    } catch (error) {
        const busy = error instanceof ProfileBusyError;
        const statusCode = busy ? 503 : error.name === 'TimeoutError' ? 504 : error.statusCode || 500;
        const errorMsg = busy ? 'Tagged posts queue is full.' :
            statusCode === 403 ? insufficient :
            statusCode === 400 && cursor ? 'Invalid or expired cursor. Restart pagination.' :
            'Unable to retrieve tagged posts.';
        if (busy) res.set('Retry-After', '5');
        if (statusCode >= 500 || statusCode === 429) notifyProfileFailure({
            stage: busy ? 'Queue' : 'Endpoint', taggedPosts: true, userId, statusCode, errorMsg
        });
        await logApiRequest(req, endpoint, 0, params, statusCode);
        return fail(statusCode, errorMsg);
    }
});

// --- EXPRESS ROUTE: INSTAGRAM POST COMMENTS ---
const { getPostComments } = require('./src/services/instagram-comments');
const { validCursor: validCommentCursor } = require('./src/scrapers/instagram-pagination');
const { COMMENTS_WITH_REPLIES_COST } = require('./src/services/instagram-profile-credits');

app.get('/v1/instagram/post/comments', async (req, res) => {
    const { url, cursor, include_replies, cache_max_age: age } = req.query;
    const fail = (status, error) => res.status(status).json({ success: false, error, credits_charged: 0 });
    const shortcode = typeof url === 'string' && /^https?:\/\//i.test(url.trim()) && parseShortcode(url);
    if (!shortcode) return fail(400, 'Provide an Instagram post or reel URL in url.');
    if (cursor !== undefined && !validCommentCursor(cursor)) {
        return fail(400, 'Use the cursor from the previous page, or omit cursor to start over.');
    }
    if (include_replies !== undefined && (typeof include_replies !== 'string' || !/^(true|false)$/i.test(include_replies))) {
        return fail(400, 'Set include_replies to true or false.');
    }
    if (age !== undefined && !instagramCacheAges.has(age)) return fail(400, 'Invalid cache_max_age.');

    const includeReplies = include_replies?.toLowerCase() === 'true';
    const required = includeReplies ? COMMENTS_WITH_REPLIES_COST + ' credits' : '1 credit';
    const endpoint = '/v1/instagram/post/comments';
    const params = { shortcode, paginated: !!cursor, include_replies: includeReplies, cache_max_age: age };
    try {
        let remaining = req.user.credits;
        const result = await getPostComments({ shortcode, cursor, includeReplies, cache_max_age: age }, async cost => {
            remaining = await chargeProfile(req.user, cost);
            if (remaining + cost > 200 && remaining <= 200) sequenzy.trackCreditDepletion(req.user, remaining);
        }, req.user.credits);
        res.locals.profileLogged = true;
        await logApiRequest(req, endpoint, result.credits_charged, params, 200);
        return res.status(200).json({ success: true, credits_remaining: remaining, ...result });
    } catch (error) {
        const busy = error instanceof ProfileBusyError;
        const statusCode = busy ? 503 : error.name === 'TimeoutError' ? 504 : error.statusCode || 500;
        const quota = error.code === 'COMMENTS_QUOTA';
        const errorMsg = busy ? 'Comments queue is full.' :
            quota ? 'Comment retrieval is temporarily unavailable. Please try again later.' :
            statusCode === 403 ? 'Insufficient credits. This request requires ' + required + '.' :
            statusCode === 400 && cursor ? 'Invalid or expired cursor. Restart pagination.' :
            statusCode === 409 ? 'Comments changed. Restart pagination from the first page.' :
            statusCode === 404 ? 'Instagram post unavailable.' : 'Unable to retrieve comments.';
        if (busy) res.set('Retry-After', '5');
        if (statusCode >= 500 || statusCode === 429) notifyProfileFailure({
            stage: busy ? 'Queue' : quota ? 'Quota' : 'Endpoint', comments: true, shortcode, statusCode,
            errorMsg: quota ? 'Managed comments quota unavailable. Paid calls paused for five minutes.' : errorMsg
        });
        await logApiRequest(req, endpoint, 0, params, statusCode);
        return fail(statusCode, errorMsg);
    }
});

// --- 2. EXPRESS ROUTE ---

// --- 2. EXPRESS ROUTE ---
// Global /v1 authentication already ran. Share the conditional debit with Instagram.
const { channelDetails } = require('./src/youtube/channel');
app.get('/v1/youtube/channel', channelDetails({ chargeProfile, logApiRequest, sequenzy }));


// --- EXPRESS ROUTE: YOUTUBE CHANNEL VIDEOS ---
app.get('/v1/youtube/channel/videos', channelDetails({ chargeProfile, logApiRequest, sequenzy, videos: true }));


// --- EXPRESS ROUTE: YOUTUBE CHANNEL PLAYLISTS ---
app.get('/v1/youtube/channel/playlists', channelDetails({ chargeProfile, logApiRequest, sequenzy, playlists: true }));


// --- EXPRESS ROUTE: YOUTUBE CHANNEL LIVES ---
app.get('/v1/youtube/channel/lives', channelDetails({ chargeProfile, logApiRequest, sequenzy, lives: true }));

// --- EXPRESS ROUTE: YOUTUBE CHANNEL COMMUNITY POSTS ---
app.get('/v1/youtube/channel/community-posts', channelDetails({ chargeProfile, logApiRequest, sequenzy, posts: true }));


// --- EXPRESS ROUTE: YOUTUBE CHANNEL SHORTS ---
app.get('/v1/youtube/channel/shorts', channelDetails({ chargeProfile, logApiRequest, sequenzy, shorts: true }));


// --- EXPRESS ROUTE: YOUTUBE SINGLE VIDEO ---
const { videoDetails, transcriptDetails } = require('./src/youtube/video');
app.get('/v1/youtube/video', videoDetails({ chargeProfile, logApiRequest, sequenzy }));

// --- EXPRESS ROUTE: YOUTUBE TRANSCRIPT ---
app.get('/v1/youtube/transcript', transcriptDetails({ chargeProfile, logApiRequest, sequenzy }));

// --- EXPRESS ROUTE: YOUTUBE SEARCH ---
const { youtubeSearch } = require('./src/youtube/search');
app.get('/v1/youtube/search', youtubeSearch({ chargeProfile, logApiRequest, sequenzy }));

// --- EXPRESS ROUTE: YOUTUBE VIDEO COMMENTS ---
const { videoComments } = require('./src/youtube/video-comments');
app.get('/v1/youtube/video/comments', videoComments({ chargeProfile, logApiRequest, sequenzy }));

// --- EXPRESS ROUTE: GOOGLE SEARCH ---
const { googleSearch } = require('./src/google/search');
app.get('/v1/google/search', googleSearch({ chargeProfile, logApiRequest, sequenzy }));

// --- EXPRESS ROUTE: TIKTOK KEYWORD SEARCH ---
app.get('/v1/tiktok/search/keyword', require('./src/tiktok/keyword').keywordSearch({ chargeProfile, logApiRequest, sequenzy }));

// --- EXPRESS ROUTE: TIKTOK USERS SEARCH ---
app.get('/v1/tiktok/search/users', require('./src/tiktok/users').userSearch({ chargeProfile, logApiRequest, sequenzy }));

// --- EXPRESS ROUTE: TIKTOK USER FOLLOWERS ---
app.get('/v1/tiktok/user/followers', require('./src/tiktok/followers').followers({ chargeProfile, logApiRequest, sequenzy }));

app.get('/v1/tiktok/user/following', require('./src/tiktok/following').following({ chargeProfile, logApiRequest, sequenzy }));


// --- EXPRESS ROUTE: TIKTOK VIDEO COMMENTS ---
app.get('/v1/tiktok/video/comments', require('./src/tiktok/comments').comments({ chargeProfile, logApiRequest, sequenzy }));

// --- EXPRESS ROUTE: TIKTOK USER LIVE ---
app.get('/v1/tiktok/user/live', require('./src/tiktok/live').live({ chargeProfile, logApiRequest, sequenzy }));


// --- EXPRESS ROUTE: TIKTOK VIDEO TRANSCRIPT ---
app.get('/v1/tiktok/video/transcript', require('./src/tiktok/transcript').transcript({ chargeProfile, logApiRequest, sequenzy }));


// --- EXPRESS ROUTE: TIKTOK SINGLE VIDEO ---
app.get('/v1/tiktok/video', require('./src/tiktok/video').video({ chargeProfile, logApiRequest, sequenzy }));

// --- EXPRESS ROUTE: TIKTOK PROFILE VIDEOS ---
app.get('/v1/tiktok/profile/videos', require('./src/tiktok/profile-videos').profileVideos({ chargeProfile, logApiRequest, sequenzy }));


// --- EXPRESS ROUTE: TIKTOK PROFILE REGION ---
app.get('/v1/tiktok/profile/region', require('./src/tiktok/profile-region').profileRegion({ chargeProfile, logApiRequest, sequenzy }));


// --- EXPRESS ROUTE: TIKTOK PROFILE ---
app.get('/v1/tiktok/profile', require('./src/tiktok/profile').profile({ chargeProfile, logApiRequest, sequenzy }));


// --- EXPRESS ROUTE: TIKTOK COLLECTION VIDEOS ---
app.get('/v1/tiktok/collection/videos', require('./src/tiktok/collection-videos').collectionVideos({ chargeProfile, logApiRequest, sequenzy }));

// --- EXPRESS ROUTE: LINKEDIN PROFILE ---
app.get('/v1/linkedin/profile', require('./src/linkedin/profile').profile({ chargeProfile, logApiRequest, sequenzy }));


// --- EXPRESS ROUTE: LINKEDIN EMAIL FINDER ---
app.get('/v1/linkedin/email', authMiddleware, async (req, res) => {
    const profileUrl = req.query.profileUrl || req.query.url;
    const costToUser = 15;

    if (!profileUrl || typeof profileUrl !== 'string' || profileUrl.trim() === '') {
        return res.status(400).json({
            success: false,
            error: "400 Bad Request: Missing required parameter 'profileUrl'."
        });
    }

    const cleanProfileUrl = profileUrl.trim();

    if (req.user.credits < costToUser) {
        return res.status(403).json({
            success: false,
            error: `403 Forbidden: Insufficient credits. This request requires ${costToUser} credits.`
        });
    }

    try {
        const apiKey = process.env.GETANYAPI_KEY;
        if (!apiKey) throw new Error('Missing extraction API key in environment');

        const response = await fetch('https://api.getanyapi.com/v1/run/linkedin.email', {
            method: 'POST',
            headers: {
                Authorization: `Bearer ${apiKey}`,
                'Content-Type': 'application/json'
            },
            body: JSON.stringify({ profileUrl: cleanProfileUrl }),
            signal: AbortSignal.timeout(25000)
        });

        let payload;
        try {
            payload = await response.json();
        } catch (parseError) {
            throw new Error(`Extraction server returned invalid JSON (HTTP ${response.status})`);
        }

        if (!response.ok) {
            const serverError = payload.error || response.statusText || 'Failed to find LinkedIn email';
            const error = new Error(`Server Error: ${serverError}`);
            error.statusCode = response.status;
            throw error;
        }

        const output = payload.output || {};
        req.user.credits -= costToUser;

        // [NEW] LOG SUCCESS
        await logApiRequest(req, '/v1/linkedin/email', costToUser, { profileUrl: cleanProfileUrl }, 200);

        return res.status(200).json({
            success: true,
            credits_remaining: req.user.credits,
            credits_charged: costToUser,
            found: output.found ?? false,
            data: output.data ?? null,
            ...(output.reason ? { reason: output.reason } : {})
        });
    } catch (error) {
        const isTimeout = error.name === 'TimeoutError';
        const statusCode = isTimeout
            ? 504
            : (error.statusCode >= 400 && error.statusCode < 500 ? error.statusCode : 500);
        
        // White-labeled
        const errorMessage = isTimeout
            ? '504 Gateway Timeout: The extraction server took too long to find the LinkedIn email.'
            : error.message || 'Internal Server Error';

        if (typeof notifyFailure === 'function') {
            notifyFailure({
                endpoint: '/v1/linkedin/email',
                params: { profileUrl: cleanProfileUrl },
                statusCode,
                errorMsg: errorMessage
            });
        }

        // [NEW] LOG FAILURE (Cost = 0)
        await logApiRequest(req, '/v1/linkedin/email', 0, { profileUrl: cleanProfileUrl }, statusCode);

        return res.status(statusCode).json({
            success: false,
            error: errorMessage
        });
    }
});


// --- EXPRESS ROUTE: LINKEDIN COMPANY ---
app.get('/v1/linkedin/company', require('./src/linkedin/company').company({ chargeProfile, logApiRequest, sequenzy }));

// --- EXPRESS ROUTE: LINKEDIN COMPANY POSTS ---
app.get('/v1/linkedin/company/posts', require('./src/linkedin/company-posts').companyPosts({ chargeProfile, logApiRequest, sequenzy }));


// --- EXPRESS ROUTE: LINKEDIN SEARCH POSTS ---
app.get('/v1/linkedin/search/posts', require('./src/linkedin/search-posts').searchPosts({ chargeProfile, logApiRequest, sequenzy }));


// --- EXPRESS ROUTE: LINKEDIN SINGLE POST ---
app.get('/v1/linkedin/post', require('./src/linkedin/post').post({ chargeProfile, logApiRequest, sequenzy }));
app.use('/v1/linkedin', require('./src/linkedin/engagement').engagementRoutes({ chargeProfile, logApiRequest, sequenzy }));

const { handler: facebookProfileHandler } = require('./src/facebook/profile');

// --- EXPRESS ROUTE: FACEBOOK GROUP INFO ---
app.get('/v1/facebook/group', require('./src/facebook/group').group({ chargeProfile, logApiRequest, sequenzy }));


// --- EXPRESS ROUTE: FACEBOOK GROUP POSTS ---
app.get('/v1/facebook/group/posts', require('./src/facebook/group-posts').groupPosts({ chargeProfile, logApiRequest, sequenzy }));


// --- EXPRESS ROUTE: FACEBOOK POST COMMENTS ---
app.get('/v1/facebook/post/comments', require('./src/facebook/post-comments').postComments({ chargeProfile, logApiRequest, sequenzy }));

// --- EXPRESS ROUTE: FACEBOOK SINGLE POST ---
app.get('/v1/facebook/post', require('./src/facebook/post').post({ chargeProfile, logApiRequest, sequenzy }));


// --- EXPRESS ROUTE: FACEBOOK PROFILE REELS ---
app.get('/v1/facebook/profile/reels', require('./src/facebook/profile-reels').profileReels({ chargeProfile, logApiRequest, sequenzy }));


// --- EXPRESS ROUTE: FACEBOOK PROFILE PHOTOS ---
app.get('/v1/facebook/profile/photos', require('./src/facebook/profile-photos').profilePhotos({ chargeProfile, logApiRequest, sequenzy }));

// --- EXPRESS ROUTE: FACEBOOK PROFILE POSTS ---
app.get('/v1/facebook/profile/posts', facebookProfileHandler('profilePosts', { chargeProfile, logApiRequest, sequenzy }));
app.get('/v1/facebook/profile/events', facebookProfileHandler('profileEvents', { chargeProfile, logApiRequest, sequenzy }));
app.get('/v1/facebook/post/transcript', facebookProfileHandler('postTranscript', { chargeProfile, logApiRequest, sequenzy }));
app.get('/v1/facebook/profile', facebookProfileHandler('profile', { chargeProfile, logApiRequest, sequenzy }));

// Twitter / X
const { twitterHandler } = require('./src/twitter/routes');
const twitterOptions = { chargeProfile, logApiRequest, sequenzy };
app.get('/v1/twitter/tweet/transcript', twitterHandler('transcript', twitterOptions));
app.get('/v1/twitter/community', twitterHandler('community', twitterOptions));
app.get('/v1/twitter/community/tweets', twitterHandler('communityTweets', twitterOptions));
app.get('/v1/twitter/tweet', twitterHandler('tweet', twitterOptions));
app.get('/v1/twitter/profile/tweets', twitterHandler('profileTweets', twitterOptions));
app.get('/v1/twitter/profile', twitterHandler('profile', twitterOptions));

// --- EXPRESS ROUTE: TIKTOK PRODUCT DETAILS ---
const { shopHandler } = require('./src/tiktok/shop');
const shopOptions = { chargeProfile, logApiRequest, sequenzy };
app.get('/v1/tiktok/product', shopHandler('product', shopOptions));
app.get('/v1/tiktok/shop/product/reviews', shopHandler('reviews', shopOptions));
app.get('/v1/tiktok/shop/products', shopHandler('products', shopOptions));
app.get('/v1/tiktok/shop/search', shopHandler('search', shopOptions));

// --- EXPRESS ROUTE: LINKEDIN ADS SEARCH ---
app.get('/v1/linkedin/ads/search', require('./src/linkedin/ads-search').adsSearch({ chargeProfile, logApiRequest, sequenzy }));


const { mountAds } = require('./src/facebook/ads');
mountAds(app, { chargeProfile, logApiRequest, sequenzy });

// --- EXPRESS ROUTE: FACEBOOK MARKETPLACE LOCATION SEARCH ---
app.get('/v1/facebook/marketplace/location/search', require('./src/facebook/marketplace-location-search').locationSearch({
    chargeProfile, logApiRequest, sequenzy
}));

// --- EXPRESS ROUTE: FACEBOOK MARKETPLACE SEARCH ---
app.get('/v1/facebook/marketplace/search', authMiddleware, async (req, res) => {
    const {
        query, lat, lng, radius_km, min_price, max_price, count,
        sort_by, delivery_method, condition, date_listed, availability, cursor
    } = req.query;

    if (!query || !lat || !lng) {
        return res.status(400).json({
            success: false,
            error: "400 Bad Request: Missing required parameters. 'query', 'lat', and 'lng' are required."
        });
    }

    const cleanQuery = query.trim();
    const safeLat = lat.trim();
    const safeLng = lng.trim();

    const costToUser = 1;
    if (req.user.credits < costToUser) {
        return res.status(403).json({
            success: false,
            error: `403 Forbidden: Insufficient credits. This request requires ${costToUser} credit.`
        });
    }

    try {
        const apiKey = process.env.SCRAPE_CREATORS_API_KEY;
        if (!apiKey) {
            throw new Error("Missing extraction API Key in environment configuration");
        }

        const targetUrl = new URL('https://api.scrapecreators.com/v1/facebook/marketplace/search');
        targetUrl.searchParams.append('query', cleanQuery);
        targetUrl.searchParams.append('lat', safeLat);
        targetUrl.searchParams.append('lng', safeLng);

        if (radius_km) targetUrl.searchParams.append('radius_km', radius_km.trim());
        if (min_price) targetUrl.searchParams.append('min_price', min_price.trim());
        if (max_price) targetUrl.searchParams.append('max_price', max_price.trim());
        if (count) targetUrl.searchParams.append('count', count.trim());
        if (sort_by) targetUrl.searchParams.append('sort_by', sort_by.trim());
        if (delivery_method) targetUrl.searchParams.append('delivery_method', delivery_method.trim());
        if (condition) targetUrl.searchParams.append('condition', condition.trim());
        if (date_listed) targetUrl.searchParams.append('date_listed', date_listed.trim());
        if (availability) targetUrl.searchParams.append('availability', availability.trim());
        if (cursor) targetUrl.searchParams.append('cursor', cursor.trim());

        const response = await fetch(targetUrl.toString(), {
            method: 'GET',
            headers: {
                'x-api-key': apiKey,
                'Content-Type': 'application/json'
            },
            signal: AbortSignal.timeout(20000)
        });

        const payload = await response.json();

        if (!response.ok || !payload.success) {
            throw new Error(
                `Server Error: ${payload.error || response.statusText || 'Failed to search Facebook Marketplace'}`
            );
        }

        const responseData = {
            query: cleanQuery,
            has_next_page: !!payload.has_next_page,
            cursor: payload.cursor || null,
            listings: Array.isArray(payload.listings) ? payload.listings.map(item => ({
                id: item.id || "",
                url: item.url || "",
                title: item.title || "",
                price: item.price ? {
                    formatted: item.price.formatted_amount || "",
                    amount: item.price.amount || 0
                } : null,
                location: item.location ? {
                    city: item.location.city || "",
                    state: item.location.state || "",
                    display_name: item.location.display_name || ""
                } : null,
                primary_photo: item.primary_photo?.url || null,
                delivery_types: Array.isArray(item.delivery_types) ? item.delivery_types : [],
                is_pending: !!item.is_pending,
                is_sold: !!item.is_sold
            })) : []
        };

        const actualCost = payload.credits_charged === 0 ? 0 : costToUser;
        req.user.credits -= actualCost;

        const requestParamsLog = { 
            query: cleanQuery, lat: safeLat, lng: safeLng, radius_km, min_price, max_price, 
            count, sort_by, delivery_method, condition, date_listed, availability, cursor 
        };

        // [NEW] LOG SUCCESS
        await logApiRequest(req, '/v1/facebook/marketplace/search', actualCost, requestParamsLog, 200);

        return res.status(200).json({
            success: true,
            credits_remaining: req.user.credits,
            credits_charged: actualCost,
            ...responseData
        });

    } catch (error) {
        const isTimeout = error.name === 'TimeoutError' || error.message.includes('Timeout');
        const statusCode = error.message.includes('404') ? 404 : (isTimeout ? 504 : 500);
        
        // White-labeled
        const finalErrorMsg = isTimeout 
            ? "504 Gateway Timeout: The extraction server took too long to fetch marketplace listings." 
            : error.message;

        const requestParamsLog = { 
            query: cleanQuery, lat: safeLat, lng: safeLng, radius_km, min_price, max_price, 
            count, sort_by, delivery_method, condition, date_listed, availability, cursor 
        };

        if (typeof notifyFailure === 'function') {
            notifyFailure({ 
                endpoint: '/v1/facebook/marketplace/search', 
                params: requestParamsLog, 
                statusCode: statusCode, 
                errorMsg: finalErrorMsg 
            });
        }

        // [NEW] LOG FAILURE (Cost = 0)
        await logApiRequest(req, '/v1/facebook/marketplace/search', 0, requestParamsLog, statusCode);

        return res.status(statusCode).json({ 
            success: false, 
            error: finalErrorMsg 
        });
    }
});

// --- EXPRESS ROUTE: FACEBOOK MARKETPLACE ITEM ---
app.get('/v1/facebook/marketplace/item', authMiddleware, async (req, res) => {
    const { id, url } = req.query;

    if (!id && !url) {
        return res.status(400).json({ 
            success: false, 
            error: "400 Bad Request: Missing required parameter. Provide either 'id' or 'url'." 
        });
    }

    const safeId = id ? id.trim() : null;
    const cleanUrl = url ? url.trim().split('?')[0] : null; 

    const costToUser = 1;
    if (req.user.credits < costToUser) {
        return res.status(403).json({ 
            success: false, 
            error: `403 Forbidden: Insufficient credits. This request requires ${costToUser} credit.` 
        });
    }

    try {
        const apiKey = process.env.SCRAPE_CREATORS_API_KEY;
        if (!apiKey) {
            throw new Error("Missing extraction API Key in environment configuration");
        }

        const targetUrl = new URL('https://api.scrapecreators.com/v1/facebook/marketplace/item');
        if (safeId) targetUrl.searchParams.append('id', safeId);
        if (cleanUrl) targetUrl.searchParams.append('url', cleanUrl);

        const response = await fetch(targetUrl.toString(), {
            method: 'GET',
            headers: { 
                'x-api-key': apiKey,
                'Content-Type': 'application/json'
            },
            signal: AbortSignal.timeout(20000) 
        });

        const payload = await response.json();

        if (!response.ok || !payload.success) {
            throw new Error(
                `Server Error: ${payload.error || response.statusText || 'Failed to fetch Marketplace item details'}`
            );
        }

        const responseData = {
            id: payload.id || safeId || "",
            url: payload.url || cleanUrl || "",
            title: payload.title || "",
            description: payload.description || "",
            creation_time: payload.creation_time || null,
            listing_date_text: payload.listing_date_text || null,
            availability_text: payload.availability_text || null,
            location: {
                text: payload.location_text || "",
                latitude: payload.location?.latitude || null,
                longitude: payload.location?.longitude || null
            },
            price: payload.price ? {
                formatted: payload.price.formatted_amount_zeros_stripped || "",
                amount: payload.price.amount || 0,
                currency: payload.price.currency || "USD"
            } : null,
            category_id: payload.category_id || "",
            attributes: Array.isArray(payload.attributes) ? payload.attributes.map(attr => ({
                name: attr.attribute_name || "",
                value: attr.value || "",
                label: attr.label || ""
            })) : [],
            photos: Array.isArray(payload.photos) ? payload.photos.map(photo => ({
                id: photo.id || "",
                url: photo.url || "",
                width: photo.width || 0,
                height: photo.height || 0
            })) : [],
            status: {
                is_live: !!payload.is_live,
                is_sold: !!payload.is_sold,
                is_pending: !!payload.is_pending,
                is_hidden: !!payload.is_hidden,
                is_shipping_offered: !!payload.is_shipping_offered
            },
            delivery_types: Array.isArray(payload.delivery_types) ? payload.delivery_types : [],
            seller: payload.seller ? {
                id: payload.seller.id || "",
                name: payload.seller.name || "",
                profile_url: payload.seller.profile_url || ""
            } : null
        };

        const actualCost = payload.credits_charged === 0 ? 0 : costToUser;
        req.user.credits -= actualCost;

        // [NEW] LOG SUCCESS
        await logApiRequest(req, '/v1/facebook/marketplace/item', actualCost, { id: safeId, url: cleanUrl }, 200);

        return res.status(200).json({
            success: true,
            credits_remaining: req.user.credits,
            credits_charged: actualCost,
            ...responseData
        });

    } catch (error) {
        const isTimeout = error.name === 'TimeoutError' || error.message.includes('Timeout');
        const statusCode = error.message.includes('404') ? 404 : (isTimeout ? 504 : 500);
        
        // White-labeled
        const finalErrorMsg = isTimeout 
            ? "504 Gateway Timeout: The extraction server took too long to fetch marketplace item data." 
            : error.message;

        if (typeof notifyFailure === 'function') {
            notifyFailure({ 
                endpoint: '/v1/facebook/marketplace/item', 
                params: { id: safeId, url: cleanUrl }, 
                statusCode: statusCode, 
                errorMsg: finalErrorMsg 
            });
        }

        // [NEW] LOG FAILURE (Cost = 0)
        await logApiRequest(req, '/v1/facebook/marketplace/item', 0, { id: safeId, url: cleanUrl }, statusCode);

        return res.status(statusCode).json({ 
            success: false, 
            error: finalErrorMsg 
        });
    }
});


const { trustpilotHandler } = require('./src/trustpilot/routes');
const trustpilotOptions = { chargeProfile, logApiRequest, sequenzy };
app.get('/v1/trustpilot/reviews', trustpilotHandler('reviews', trustpilotOptions));
app.get('/v1/trustpilot/search', trustpilotHandler('search', trustpilotOptions));

const { yellowpagesSearch } = require('./src/yellowpages/search');
app.get('/v1/yellowpages/search', yellowpagesSearch({ chargeProfile, logApiRequest, sequenzy }));


const { zillowHandler } = require('./src/zillow/routes');
const zillowOptions = { chargeProfile, logApiRequest, sequenzy };
app.get('/v1/zillow/search', zillowHandler('search', zillowOptions));
app.get('/v1/zillow/item', zillowHandler('item', zillowOptions));


const { mapsHandler } = require('./src/gmaps/routes');
const mapsOptions = { chargeProfile, logApiRequest, sequenzy };
app.get('/v1/gmaps/reviews', mapsHandler('reviews', mapsOptions));
app.get('/v1/gmaps/search', mapsHandler('search', mapsOptions));


const { amazonHandler } = require('./src/amazon/routes');
const amazonOptions = { chargeProfile, logApiRequest, sequenzy };
app.get('/v1/amazon/product', amazonHandler('product', amazonOptions));
app.get('/v1/amazon/search', amazonHandler('search', amazonOptions));
app.get('/v1/amazon/storefront', amazonHandler('storefront', amazonOptions));

const { threadsHandler } = require('./src/threads/routes');
const threadsOptions = { chargeProfile, logApiRequest, sequenzy };
app.get('/v1/threads/profile', threadsHandler('profile', threadsOptions));
app.get('/v1/threads/user/posts', threadsHandler('posts', threadsOptions));
app.get('/v1/threads/search', threadsHandler('search', threadsOptions));
app.get('/v1/threads/post', threadsHandler('post', threadsOptions));
app.get('/v1/threads/search/users', threadsHandler('users', threadsOptions));

app.use('/v1', unexpectedApiError);

// Catch-all for undefined API routes
app.use((req, res) => {
    res.status(404).json({
        success: false,
        error: "404 Not Found: The requested API endpoint does not exist."
    });
});

app.listen(PORT, '0.0.0.0', () => {
    console.log(`SignalQub API is awake and listening on port ${PORT}`);
    sequenzy.startSignupListener(supabase);
    sequenzy.startIdleUserScanner(supabase);
});
