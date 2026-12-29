# TikTok collection videos

Send an authenticated GET to `/v1/tiktok/collection/videos` with `url` set to a full public collection URL. For example, use `https://www.tiktok.com/@kibblemaster808/collection/Want-to-go-7665668414573546258`. Encode query values with URLSearchParams. Share tracking parameters are stripped. Short redirect links are unsupported.

When `has_more` is true, pass the previous `max_cursor` unchanged as `cursor` alongside the same URL. Omit the cursor to restart. Each fresh page costs one customer credit. Concurrent duplicates, provider cache hits and failures are free. This endpoint has no result cache and rejects `cache_max_age`.

A successful response includes `success`, `credits_remaining`, `credits_charged`, `collection_id`, `has_more`, `max_cursor`, `status_code`, `status_msg` and `videos`. Collection and video IDs remain strings. Videos may come from different creators. Invalid input returns 400, insufficient credit 403, unavailable content 404, throttling 429, invalid upstream data 502, queue overload 503 and timeout 504.

## Source and verification

[ScrapeCreators collection videos](https://docs.scrapecreators.com/v1/tiktok/collection/videos/) is the sole source for every page. Set SCRAPE_CREATORS_API_KEY. The service limits each request to ten seconds and pauses for five minutes after three consecutive temporary failures.

Local first-page checks used the example above with no cursor. One HTTP and one Playwright attempt per proxy timed out without usable collection data.

| Proxy | HTTP | Playwright |
| --- | --- | --- |
| Decodo | 11.184 s including module initialization | 9.416 s |
| Rayobyte | 9.607 s | 9.408 s |

The initial managed check timed out at 10.018 s with unknown billing. A separate service check validated six videos, the matching collection ID and a final page in 3.027 s. It reported one provider credit. These timings exclude database and customer HTTP work. Run `node --test src/services/tiktok-collection-videos.test.js` for offline coverage including simulated pagination, billing and alerts.
