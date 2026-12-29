# LinkedIn Ads Library search

`GET /v1/linkedin/ads/search?company=Microsoft`

Use the existing API key. Each successful fresh page costs one credit. Shared in-flight duplicates, provider cache hits and failures are free. No pages are saved. Omit `cache_max_age`.

- Supply at least one of `company`, `keyword` or numeric `companyId`. Each text filter accepts up to 500 characters.
- Optional `countries` accepts comma-separated two-letter codes such as `US,CA`.
- Use `startDate` and `endDate` together as YYYY-MM-DD. The supported range runs from one year ago through yesterday in UTC.
- Keep all filters unchanged and send the previous `pagination_token` as `paginationToken` or `pagination_token`, encoded once. Stop when `has_more` is false. Omit the token to restart.

The response includes `success`, `credits_remaining`, `credits_charged`, `total_ads`, `has_more`, `pagination_token` and `ads`. Each ad includes a string ID, advertiser, content, performance, duration and targeting. Keep the first-page total because continuation pages can omit it. Missing totals return null.

## Public coverage and fallback

Rayobyte runs first, followed by Decodo and then [ScrapeCreators](https://docs.scrapecreators.com/v1/linkedin/ads/search/). Each attempt is capped at ten seconds. The first HTTP request uses the public search page. Subsequent pages use LinkedIn's public Show more fragment. Adding a token to the ordinary search page repeated all 24 IDs in both proxy probes.

Public results are ad previews. Copy can be truncated. Video previews may only include a thumbnail. Company links, promotion details, destination, CTA, impressions, dates and targeting can be absent. The service does not make paid requests to fill optional fields. Browser use was limited to discovering pagination.

## Local verification

One final sample per page and proxy for `company=Microsoft`, with no other filters and the paid fallback disabled. Times include HTTP retrieval, extraction and validation.

| Page | Rayobyte | Decodo | Result |
| --- | ---: | ---: | --- |
| First | 3.835 s | 2.451 s | 24 ads, 26,959 total at the time of the check |
| Next | 1.265 s | 1.225 s | 24 more ads, no overlapping IDs, total omitted |

An earlier Rayobyte probe timed out after 9.373 seconds. A separate managed continuation using a public token took 9.332 seconds and returned 24 ads without overlap for one provider credit. These are local retrieval times. They exclude application authentication, queues, billing and logging.

Run `node --test src/services/linkedin-ads-search.test.js` for offline coverage.
