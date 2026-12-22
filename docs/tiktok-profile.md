# TikTok profile

Send an authenticated `GET /v1/tiktok/profile?handle=stoolpresidente`. A leading @ is optional. You can supply a numeric `user_id` alone or alongside the handle. Keep the ID as a string. Both identifiers must match when supplied together. This route has no pagination.

The response contains `success`, `user`, `stats`, `cached`, `cached_at`, `credits_remaining` and `credits_charged`. Public results include the ID, handle, nickname, follower count, following count and likes. TikTok can round displayed counts. A bio, thumbnail, verification flag and other fields depend on what the source provides.

**A missing total is returned as `stats.videoCount: null`.** A real zero remains zero. The scraper never counts recent clips to estimate the total or spends a provider credit to fill it in.

## Retrieval and billing

- Handle searches read TikTok's public creator embed over HTTP using Decodo, then Rayobyte if needed. Each attempt has a 9.6 second HTTP deadline and a 10 second validation budget. The combined request can take longer. No browser or media downloads are required.
- [ScrapeCreators](https://docs.scrapecreators.com/v1/tiktok/profile/) is the last fallback when public attempts fail or are unavailable. ID-only lookups use it directly because the public embed needs a handle. A confirmed private profile stops the lookup with HTTP 404. Temporary failures trigger grouped Discord warnings. Three consecutive failures pause that provider for five minutes.
- A fresh result costs one customer credit. Failed lookups, cache hits and concurrent duplicates sharing a lookup incur no additional charge. Omit `cache_max_age` for fresh results. To opt in, use `1d`, `3d`, `7d`, `14d` or `30d`.
- Invalid input returns 400. Insufficient balance returns 403. Full local queues return 503 with `Retry-After: 5`. A managed rate limit returns 429 and a managed timeout returns 504.

## Verification

Run `node --test src/services/tiktok-profile.test.js`. The tests mock external calls, billing and notifications.

Local HTTP checks with the paid fallback disabled used one attempt per cell. Elapsed times include extraction and validation. The second check included the known ID `6659752019493208069` alongside the handle. Neither check requested cache.

| Public profile | Decodo | Rayobyte |
| --- | --- | --- |
| @tiktok | Valid profile in 8.602 s, video total unavailable | Timeout in 9.620 s |
| @stoolpresidente | Timeout in 9.616 s | Timeout in 9.609 s |

An earlier Decodo embed probe for @stoolpresidente returned the matching ID in 8.734 s. Public availability varied between attempts. A separate ID-only verification used one managed credit. These samples measure individual lookups and do not establish deployed throughput.
