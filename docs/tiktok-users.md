# TikTok user search

Send an authenticated GET /v1/tiktok/search/users?query=coffee. Supply a nonempty query. Optional trim accepts true or false and defaults to false. Continue with the same options and the exact cursor from the previous response while has_more is true. Restart without a cursor if it expires.

The response contains success, credits_remaining, credits_charged, cursor, has_more and users. Each user has uid, sec_uid, handle, nickname, bio, follower_count, following_count, video_count, total_likes, is_verified, is_private and avatar_url. IDs are strings. Missing counts and flags are null. Trimmed responses may omit the bio, video and like counts, and privacy and verification flags. Duplicate IDs are removed within a page. Results can overlap between pages. Clients collecting unique users should deduplicate by uid.

The route has no cache_max_age option. Supplying it returns HTTP 400. Every fresh successful page costs one customer credit. Failed requests, provider cache hits and simultaneous duplicates sharing a lookup cost zero additional credits.

[ScrapeCreators user search](https://docs.scrapecreators.com/v1/tiktok/search/users/) is the only provider. Set SCRAPE_CREATORS_API_KEY. Budget one provider credit per request. Three consecutive temporary failures pause lookups for five minutes.

## Verification

Run node --test src/services/tiktok-users.test.js offline. A local public search for coffee on page one with default options returned empty HTTP 200 bodies through Decodo in 2.831 seconds and Rayobyte in 2.987 seconds, one attempt each. Live managed checks returned 30 rows on each of the first two full pages, with six repeated IDs on page two. A separate first-page check through the service returned 25 unique full profiles and another returned 30 trimmed profiles. Results change between requests.
