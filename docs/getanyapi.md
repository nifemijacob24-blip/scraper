# GetAnyAPI routing

Configure `GETANYAPI_KEY` in the environment of the Node process. Restart the process after a key change. The new integrations also accept the older `ANYAPI_KEY` setting. The application sends the key only to the [GetAnyAPI REST API](https://getanyapi.com/docs/quickstart) as a bearer credential. The [public OpenAPI schema](https://api.getanyapi.com/openapi.json) describes each operation. Keep provider names, charges, errors and credentials out of public responses.

A compatible managed lookup selects GetAnyAPI before any paid work. Existing public paths remain active. If no key is configured or a requested option lacks support, the newly migrated routes retain the previous integration where available. A failed GetAnyAPI call on a migrated route does not trigger a retry with another paid provider. The deadline includes any dependent lookups and validation. Replays are free. A multi-call request is a replay only if every call was replayed.

## Route coverage

| GET path under /v1 | Operation | Notes |
| --- | --- | --- |
| reddit/search | reddit.search or reddit.search_comments | Use q or query. Comments with custom sorting or timeframes retain the previous integration. |
| reddit/subreddit/details | reddit.subreddit_details | Managed fallback after public lookup. Weekly activity is independent of subscribers. Missing rules, subscriber and contribution counts stay null. |
| instagram/search | instagram.search | User search only, up to 20. Hashtags, places and keywords are empty. Explicit profile URLs retain the exact-account public lookup. |
| instagram/user/tagged-posts | instagram.basic_profile and instagram.tagged_posts | Resolve and verify the numeric user_id on each fresh page before looking up the handle. The author can differ from the tagged account. |
| instagram/post/comments | instagram.post_comments and instagram.comment_replies | Public comments remain first where available. With include_replies=true, request a reply page per parent unless its reply count is zero. Up to two child calls run concurrently. The original customer price remains 15 credits for a fresh nonempty page with replies. |
| google/search | google.search | ScrapeCreators is preferred. GetAnyAPI handles new requests during cooldown or when the primary key is missing, except for last-month. |
| tiktok/search/keyword | tiktok.search_keyword | Requests with explicit region retain the previous provider. Time windows use 0, 1, 7, 30, 90 or 180 days. |
| tiktok/search/users | tiktok.search_users | Pass cursor unchanged. |
| tiktok/user/followers | tiktok.followers | Handle-based lookups. Numeric user_id requests retain the previous provider. |
| tiktok/user/following | tiktok.following | Handle required. A successful fresh page costs 2 credits. Send min_time unchanged for the next page. |
| tiktok/video/comments | tiktok.video_comments | The user ID can be missing when only a handle is available. |
| tiktok/profile/videos | tiktok.profile_videos | Latest by handle with pinned posts and no region. Numeric IDs, popular sorting, pinned exclusion and explicit regions retain the previous provider. |
| tiktok/profile/region | tiktok.profile_region | Match both the returned handle and profile URL. |
| tiktok/product | tiktok_shop.product | Product URL and region. Some optional media and SKU details can be absent. |
| tiktok/shop/product/reviews | tiktok_shop.product_reviews | Product URL or product_id, page and region. |
| tiktok/shop/products | tiktok_shop.shop_products | Store URL, region, sort order and cursor. |
| tiktok/shop/search | tiktok_shop.search | First page in supported countries. Later pages and unsupported countries use the previous provider. Total counts the items returned. |
| twitter/community | twitter.community | Check the community ID before billing. |
| twitter/community/tweets | twitter.community_tweets | Some author metadata and engagement counts may be absent. |
| facebook/profile/events | facebook.profile_events | Pass the profile URL and optional cursor. |
| facebook/adLibrary/ad/transcript | facebook.ad_transcript | A confirmed unavailable transcript is free. |
| trustpilot/search | trustpilot.search | Normalize business names, domains and profile links. |
| gmaps/reviews | maps.reviews | Use a URL containing a place ID or decimal CID, including a CID encoded in the place path. Name-only links retain Apify to avoid guessing a location. |

## Compatibility and verification

Existing Reddit subreddit posts, subreddit search, post comments, Trustpilot reviews and Zillow property and search already use GetAnyAPI. Their routing is unchanged. TikTok saved collections are distinct from creator playlists. The catalog has no matching saved-collection or Yellow Pages search operation. Their existing integrations remain active.

Use the same options across pages. Treat all continuation values as opaque strings, including min_time and max_cursor. Restart at page one after switching providers. Provider cursors from earlier deployments may be incompatible. Only routes that already support cache_max_age can reuse first-page results.

Provider fees are separate from customer credits. Instagram tagged pages typically incur two operations. A page with replies can incur one operation per parent plus the comments lookup, even if the overall request times out. Check actual costs in the provider usage log before forecasting margins.

The migration tests use simulated HTTP responses, database debits and alerts. Run `npm test` and `npm run test:morning -- --dry-run`. No proxy settings or browser paths were benchmarked for this provider-only change.
