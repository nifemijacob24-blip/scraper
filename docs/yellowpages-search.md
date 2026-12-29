# Yellow Pages search

Send an authenticated request to `GET /v1/yellowpages/search?term=plumbers&location=Austin%2C%20TX&page=1`.

| Parameter | Meaning |
| --- | --- |
| `term` | Required business name or search category, 1 to 200 characters |
| `location` | Required US location such as a city and state or ZIP code, 1 to 200 characters |
| `page` | Positive whole number, default 1. Keep the term and location unchanged when incrementing the page. |

The endpoint returns `query`, `total_results_on_page` and `businesses` along with `success`, `credits_remaining` and `credits_charged`. Businesses contain `name`, `phone`, `address`, `website`, `yellowpages_url`, `rating_indicator`, `review_count`, `rating`, `review_snippet` and `categories`. Missing ratings and counts are null. An explicit review count of zero stays zero.

Each successful fresh page costs one customer credit. Concurrent identical requests share a lookup. Duplicates sharing that lookup and failures cost zero. Search always requests fresh data and rejects `cache_max_age`. Duplicate listings are removed within a page. The response includes the count returned on that page only. There is no saved page history.

## Retrieval

Configure `APIFY_API_TOKEN` with access to the existing [Advanced Yellowpages Scraper](https://apify.com/dainty_screw/advanced-yellowpages-scraper). The service sends one US search URL to the [synchronous actor API](https://docs.apify.com/api/v2/actor-run-sync-get-dataset-items-post) with an actor input of `maxItems: 1` to limit the run to one search page. Apify subscription and usage charges are separate from customer billing. No alternate paid service runs.

The actor timeout is 9 seconds. The HTTP deadline is 9.8 seconds and the service rejects results exceeding 10 seconds through validation. An actor cold start may exhaust this budget. A bare empty dataset cannot distinguish a security check from an empty search, so it returns HTTP 502 without a debit. If supplied, source query and page metadata must match. Without source metadata, the service cannot independently detect an upstream page replay.

The shared queue returns HTTP 503 with a five-second retry delay on overload. Three consecutive provider failures pause calls for five minutes. Alerts group by endpoint and stage and omit query text and location.

## Verification

Local public probes used `plumbers` in `Austin, TX`, page 1. Each measurement represents one attempt. Both routes to the public site stopped at security verification. Production bypasses these paths.

| Proxy | HTTP through rejection | Chromium through final listing check |
| --- | ---: | ---: |
| Rayobyte | 1.631 s, HTTP 403 | 9.118 s, no listings |
| Decodo | 1.091 s, HTTP 403 | 9.012 s, no listings |

Page two was skipped on the public site because page one could not be validated. Offline tests use separate fixtures for two pages and verify URL encoding and rejection of mismatched source metadata. Live actor latency, output and pagination remain unverified. No paid actor runs or external test alerts were sent.

Run `node --test src/services/yellowpages-search.test.js` to repeat the focused checks.
