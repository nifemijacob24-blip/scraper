# Trustpilot reviews and business search

Both GET routes use the existing API key middleware. Each fresh successful lookup costs one customer credit. Simultaneous identical requests share the lookup and only the first caller pays. Provider cache hits, provider replays, failures and overload cost zero. Successful responses include `success`, `credits_remaining` and `credits_charged`. Errors include `success: false`, a customer-safe message and `credits_charged: 0`.

Both endpoints fetch fresh data. Neither accepts `cache_max_age` or offers a continuation cursor. The service never stores review or search results in the response cache.

## Reviews

`GET /v1/trustpilot/reviews?domain=example.org&limit=20&sort=recency&stars=5`

| Parameter | Accepted values |
| --- | --- |
| `domain` | Required company domain, without scheme or path. Send internationalized names as Unicode or ASCII. |
| `limit` | Positive integer, default 20. Values above 200 are capped at 200. |
| `sort` | `recency` (default), `recent`, `relevancy` or `auto`. Both recent variants request the same order. |
| `stars` | Omit to request all ratings, or pass one number from 1 to 5. |

The response includes the normalized filters in `query` and review records in `data.items`. Records include a review URL, rating and available title, text, author, country, verification, language, reviewer statistics and company reply. Timestamps ending in `Utc` use Unix seconds. An explicit not-found response returns HTTP 404. Missing or duplicate records and mismatched star filters fail validation.

Configure `ANYAPI_KEY` or `GETANYAPI_KEY` in the server environment. The existing `ANYAPI_KEY` takes precedence. Reviews call [GetAnyAPI Trustpilot Reviews](https://getanyapi.com/api/trustpilot/reviews) directly. The upstream cost depends on the result count and may include calls with no results. The customer price is fixed at one credit for a fresh success.

## Search

`GET /v1/trustpilot/search?query=Example`

Pass a company name in `query` using 1 to 500 characters. The result includes `query`, `total_results` (the returned business count) and `businesses`. For a wrapped business profile use `businesses[i].author.username` as the review domain. Flat business profiles are also accepted. A confirmed empty list returns zero results. A missing list is a failed lookup.

[GetAnyAPI](getanyapi.md) handles business search through `trustpilot.search`. Search uses the existing SocialCrawl integration only when no GetAnyAPI key is configured.

## Operational checks

Both routes use the shared lookup queue. Overload returns HTTP 503 and `Retry-After: 5` without provider work. Each managed call has a 9.8-second network deadline and a 10-second limit including validation. Three consecutive temporary failures pause that provider for five minutes. Discord notifications group failures by endpoint and stage.

Local public checks used one initial request per cell with no paid fallback. The public site explicitly rejected automated access through both proxies, including browser requests, so neither route runs a public scraper in production. Times below show seconds to HTTP rejection. No review or business data could be extracted. Browser timings measure the initial document response only.

| Public request | Rayobyte HTTP | Decodo HTTP | Rayobyte Chromium | Decodo Chromium |
| --- | ---: | ---: | ---: | ---: |
| Reviews, www.apple.com, first page, recency, no star filter | 2.014 | 1.928 | 5.214 | 3.301 |
| Business search, Apple, first page | 0.456 | 0.445 | 3.035 | 2.808 |

All eight attempts returned 403. One follow-up HTTP check of the search rejection confirmed the block. Managed tests mocked both APIs, billing and Discord. No live managed requests or paid verification calls were made.

Run `node --test src/services/trustpilot-reviews.test.js src/services/trustpilot-search.test.js` for focused coverage.
