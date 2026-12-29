# Facebook post details

Send an authenticated `GET /v1/facebook/post` with the full Facebook post URL in `url`. Encode the entire value, including any query parameters.

```http
GET /v1/facebook/post?url=https%3A%2F%2Fwww.facebook.com%2Freel%2F753347914167361
```

Each fresh lookup costs one customer credit. Failures, cache hits and concurrent duplicates sharing a lookup are free. A positive balance is required. Omit `cache_max_age` to request fresh data. Add `1d`, `3d`, `7d`, `14d` or `30d` to allow caching. Signed media links can expire before cached metadata does. Request fresh results to refresh them.

Responses contain success, credits_remaining, credits_charged, post_id, url, description, creation_time, stats, author, media, music, cached and cached_at. Post IDs are strings. The reel video ID can differ from the post ID. Media URLs point to Facebook resources. The endpoint does not download the files. Missing or abbreviated counts return null. Author verification, music and higher-resolution media can be unavailable.

## Retrieval

Page posts, group posts and numeric reel links use Rayobyte, then Decodo, then [ScrapeCreators](https://docs.scrapecreators.com/v1/facebook/post/). Other accepted URL formats, including watch, share and standalone photo links, go directly to the managed service. Canonical URL changes can prevent identity validation. Configure PROXY_URL, RAYOBYTE_PROXY_URL and SCRAPE_CREATORS_API_KEY. Budget one provider credit per fresh managed lookup.

Public HTTP requests have a 9.3 second deadline and 6 MiB response limit. Proxy results exceeding ten seconds through validation are discarded. The managed timeout is 9.8 seconds. The complete chain may take longer. Three consecutive temporary failures pause that source for five minutes in the relevant mode.

Invalid input returns 400, insufficient credit 403, unavailable content 404, throttling 429, invalid upstream data 502, local overload 503 and timeout 504. Separate Discord warnings cover provider failures, queue saturation and final outages.

## Verification

Run `node --test src/services/facebook-post.test.js` offline. Each cell below is one local fresh HTTP check through extraction and validation, with the paid fallback disabled and no database or Discord calls.

| Public fixture | Decodo | Rayobyte |
| --- | --- | --- |
| NASA photo post 1731226708372698 | 3.523 s | 5.575 s |
| Python Programming group post 1893086895216187 | 3.334 s | 3.647 s |
| Reel 753347914167361, post 1206903601483960 | 0.999 s | 1.726 s |

An earlier Decodo NASA probe timed out at 9.422 s. A preliminary Rayobyte reel probe returned HTTP 302 in 3.594 s. Both passed subsequent validation. The managed fallback and cache behavior were tested with mocks. These measurements exclude customer HTTP and billing work.
