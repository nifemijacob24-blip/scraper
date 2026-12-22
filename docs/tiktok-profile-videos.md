# TikTok profile videos

Send an authenticated GET /v1/tiktok/profile/videos?handle=tiktok&trim=true. Supply a handle with or without @ or a numeric user_id. If both are supplied, posts must match both. IDs remain strings. Optional sort_by accepts latest (default) or popular. Optional region accepts a two-letter country code. trim defaults to false and include_pinned defaults to true.

The response includes aweme_list, has_more, max_cursor and customer credits. min_cursor, status_code and a blank status_msg are preserved when available. Pass the previous max_cursor unchanged with the same profile and options while has_more is true. Pages can be short or empty. Posts from other accounts and duplicate post IDs within a page are removed. A nonempty response with no matching authors fails validation. A changing feed or pinned posts can cause overlap between pages. Deduplicate on aweme_id across pages if needed.

Successful fresh pages cost one customer credit. Concurrent duplicates, provider hits and failures are free. This route has no cache_max_age option. The [ScrapeCreators v3 profile videos API](https://docs.scrapecreators.com/v3/tiktok/profile/videos/) is the sole source. Set SCRAPE_CREATORS_API_KEY. Each successful provider page costs one credit. Calls time out in 10 seconds. Three consecutive temporary failures pause requests for five minutes.

## Verification

Run node --test src/services/tiktok-profile-videos.test.js offline. Local first-page tests with @tiktok gave these results. Each cell is one attempt.

| Method | Decodo | Rayobyte |
| --- | --- | --- |
| HTTP | Redirect in 2.183 s, 136 response bytes | Empty feed response in 5.518 s, 84,684 response bytes |
| Playwright | Unexpected navigation in 4.811 s | No usable rows in 9.751 s |

A second Rayobyte HTTP check found account metadata without an embedded video list. Both untrimmed @tiktok provider attempts timed out. Two trimmed pages took 5.060 and 6.046 seconds and returned nine and eight rows before author filtering, with no repeated IDs between pages. Two rows on each page belonged to another account. An integrated trimmed check returned seven validated posts in 7.768 seconds. A full lookup using @stoolpresidente and its ID returned ten rows in 4.782 seconds. Five provider credits were reported on successful checks. The two timeout costs are unknown.
