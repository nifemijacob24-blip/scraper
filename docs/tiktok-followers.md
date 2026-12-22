# TikTok followers

Send an authenticated GET /v1/tiktok/user/followers?handle=tiktok. Supply a handle with or without @ or a numeric user_id as a string. Optional trim defaults to false. When has_more is true, repeat the same request with min_time from the last response. Omit min_time to restart.

The response contains success, credits_remaining, credits_charged, has_more, min_time, max_time, total, next_page_token and followers. Each follower has a string uid and unique_id. Public profile text, avatar references and counts are included when available. The endpoint selects public fields and drops extra upstream metadata. Duplicate IDs within a page are removed. Unavailable page counts, times and tokens are null. Trimmed pages may omit has_more. In that case a nonempty page with an advancing positive min_time signals possible continuation.

There is no result cache. Supplying cache_max_age returns HTTP 400. A successful fresh page costs one customer credit. Concurrent duplicates, provider cache hits and failures are free. [ScrapeCreators followers](https://docs.scrapecreators.com/v1/tiktok/user/followers/) is the only provider and charges one provider credit per request. Configure SCRAPE_CREATORS_API_KEY.

## Verification

Run node --test src/services/tiktok-followers.test.js offline. Public checks for @tiktok on the initial page returned no usable follower list through Decodo in 3.828 seconds or Rayobyte in 3.493 seconds, one attempt each. Live managed requests for @tiktok returned 50 rows on the first full page and 50 more on a trimmed continuation using min_time, with no repeated IDs across those samples. A trimmed first page using numeric user_id 6659752019493208069 returned 50 followers through the service. Three provider credits were used. These observations do not guarantee a particular page size or stable rankings.
