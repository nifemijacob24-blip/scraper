# LinkedIn company posts

Send an authenticated `GET /v1/linkedin/company/posts?handle=shopify&page=1`. The default page is 1. Use whole numbers from 1 through 7. The route accepts a handle, @handle, company/handle or a full LinkedIn company URL. A full school URL is supported in `url`. The url parameter takes priority over handle. Tracking parameters are removed.

Responses contain success, credits_remaining, credits_charged, page, total_posts_returned and posts. Each post contains id as a string, url, date_published and text. Page sizes vary. An empty confirmed final page returns an empty list. This endpoint keeps no post history, so changes to the live feed between requests can shift page boundaries.

## Cost and data sources

One fresh page costs one customer credit. Failures, provider cache hits and simultaneous duplicates sharing a request are free. The endpoint rejects cache_max_age and skips local caching.

- Company page 1 uses Rayobyte HTTP and the validated company page's structured posts. Decodo exceeded the time budget and is skipped. Missing or invalid public posts trigger fallback.
- [ScrapeCreators](https://docs.scrapecreators.com/v1/linkedin/company/posts/) handles first-page fallback, school URLs and pages 2 through 7. Budget one provider credit per fresh managed page. Each provider has a separate timeout under ten seconds. Combined latency can be higher.
- Invalid input returns 400, low balance 403, unavailable pages 404, throttling 429, invalid upstream data 502, queue overload 503 and timeout 504. Failed stages send grouped Discord warnings.

## Verification

Run `node --test src/services/linkedin-company-posts.test.js` offline. Local fresh Shopify checks used company ID 784652. Each cell represents one timed check with paid fallback disabled.

| Check | Decodo | Rayobyte |
| --- | --- | --- |
| Page 1 through post validation | Timeout 9.434 s | Six posts in 2.573 s |
| Page 2 public pagination probe | Timeout 9.517 s | Timeout 9.519 s |

Earlier Shopify page probes timed out twice on Decodo. Rayobyte returned six posts in 4.920 and 4.023 seconds and a separate pagination probe encountered HTTP 403. A Decodo probe of LinkedIn's own company page timed out in 9.408 seconds.

Managed Shopify page 1 timed out once at 9.816 seconds with unknown billing. A second check returned the same six IDs in order in 4.371 seconds. Page 2 returned ten distinct IDs in 9.012 seconds with no overlap. The two successful managed requests reported one provider credit each. Pages 3 through 7 and schools were not tested live. These measurements exclude customer HTTP and billing work.
