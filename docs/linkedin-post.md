# LinkedIn post

Send an authenticated `GET /v1/linkedin/post` with the public LinkedIn URL in the `url` query parameter. For example, use `/v1/linkedin/post?url=https%3A%2F%2Fwww.linkedin.com%2Ffeed%2Fupdate%2Furn%3Ali%3Aactivity%3A7540794820794105857`. The route accepts full /posts/, /pulse/ and /feed/update/ links. It removes tracking parameters and does not follow redirects.

A fresh post costs one customer credit. Provider cache hits, simultaneous duplicates sharing a lookup and failures are free. A positive balance is required. This endpoint skips local caching and rejects cache_max_age.

Responses include success, credits_remaining, credits_charged, url, title, headline, text, date_published, author, stats, comments and more_articles. Missing counts are null. Comments are a public preview with no pagination. The total comment count can exceed the preview length. Some commenter links are unavailable. The public scraper returns an empty more_articles array. Optional fields never trigger paid enrichment.

## Sources

HTTP requests use Rayobyte, then Decodo for /posts/ and /pulse/. Feed URLs skip Rayobyte after a 403 in verification. The scraper checks the canonical page, structured identity, author, date and body. No browser or media downloads are required. [ScrapeCreators](https://docs.scrapecreators.com/v1/linkedin/post/) is the final fallback. Budget one provider credit for a fresh fallback. Per-attempt HTTP timeouts are 9.4 seconds for public lookups and 9.8 seconds for the fallback. The full chain can take longer.

Invalid input returns 400, insufficient balance 403, unavailable content 404, rate limits 429, invalid provider data 502, overload 503 and timeout 504. The service groups repeated Discord warnings and uses separate cooldowns by URL type.

## Verification

Run `node --test src/services/linkedin-post.test.js` offline. Local public checks used one independent attempt per measured cell, with paid fallback, real billing and notifications disabled. Times include retrieval and validation. No additional options were supplied.

| Public fixture | Decodo | Rayobyte | Preview comments |
| --- | --- | --- | --- |
| Shopify BFCM post 7533522025894739968 | 1.928 s | 1.315 s | 9 |
| Shopify Shell video 7540794820794105857 | 3.083 s | 2.080 s | 10 |
| Austen Allred Pulse article on fatherhood and leadership | 3.098 s | 0.989 s | 5 |
| Feed link for the Shell video | 1.485 s | Skipped after preliminary 403 in 1.297 s | 10 |

Earlier HTTP probes for the video, regular post and article also returned public data through both proxies. These are local scrape timings. They do not establish production throughput.
