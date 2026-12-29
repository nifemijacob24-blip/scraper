# Facebook group posts

Send an authenticated `GET /v1/facebook/group/posts?group_id=366190054572553&sort_by=CHRONOLOGICAL`. You can pass a Facebook group URL in `url` instead. A numeric `group_id` takes precedence. Use the same group and sort on subsequent requests. When `has_more` is true, pass the returned `cursor` unchanged using URLSearchParams or equivalent URL encoding. Omit the cursor to restart.

Each fresh page costs one customer credit. Failures, provider cache hits and simultaneous duplicates sharing the lookup are free. A positive balance is required. There is no local result cache or post history. Omit cache_max_age.

## Retrieval

- First pages for CHRONOLOGICAL (default), TOP_POSTS and RECENT_ACTIVITY use Rayobyte and then Decodo over HTTP. The scraper checks group identity, public visibility, requested sort, feed entries and pagination. Pinned highlights are separate from the feed. Public pages can contain just one post.
- [ScrapeCreators group posts](https://docs.scrapecreators.com/v1/facebook/group/posts/) handles first-page fallback, every cursor page and CHRONOLOGICAL_LISTINGS. Both public proxies repeated the first post on cursor requests. A public marketplace listing feed was not verified. Budget one provider credit per fresh managed page.
- Public HTTP calls have a 9.4 second deadline and a 4 MiB cap. Public results exceeding ten seconds through validation are discarded. The managed timeout is 9.8 seconds. Combined latency can be higher. Each mode has independent cooldowns.

The response contains success, credits_remaining, credits_charged, target, sort_by, cursor, has_more, total_returned and posts. A post includes id, text, url, permalink, publish_time, stats, author, video_details and top_comments. IDs remain strings. Missing counts are null. Public HTML results return null for video_details and an empty top_comments list. Optional fields do not trigger a paid request.

Invalid inputs return 400, low balance 403, confirmed unavailable or private groups 404, throttling 429, invalid upstream data 502, queue overload 503 and timeout 504. Temporary provider failures and endpoint outages trigger separate Discord alerts.

## Local verification

Run `node --test src/services/facebook-group-posts.test.js` offline. Live first-page checks used Python Programming, group 366190054572553, with one fresh request per cell and paid fallback disabled. Elapsed times include extraction and validation.

| Sort | Decodo | Rayobyte |
| --- | --- | --- |
| CHRONOLOGICAL | 4.303 s | 2.548 s |
| TOP_POSTS | 2.259 s | 1.461 s |
| RECENT_ACTIVITY | 2.280 s | 1.517 s |

Each returned one post and a cursor. Direct chronological cursor probes repeated the first post through Decodo in 1.509 s and Rayobyte in 2.321 s. A managed cursor probe returned three new IDs in 5.708 s. The integrated retest returned one post through Decodo in 4.191 s and three more through the managed service in 2.249 s. Both managed checks reported one credit each. The tested pages had no duplicate IDs. Live feeds can change across requests. These timings exclude production HTTP and customer database work.
