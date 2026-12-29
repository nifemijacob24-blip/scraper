# Amazon endpoints

Each authenticated GET costs one credit for a fresh result, including each search page. Duplicate requests sharing a lookup and provider cache hits are free. Failures cost zero. These endpoints have no result cache. Omit `cache_max_age`. Responses use `Cache-Control: private, no-store` and expose only customer billing.

## Requests

```http
GET /v1/amazon/product?asin=0735211299&marketplace=us
GET /v1/amazon/search?keyword=notebooks&marketplace=us&page=2
GET /v1/amazon/storefront?url=https%3A%2F%2Fwww.amazon.com%2Fshop%2Fthehomeedit
```

- Product accepts exactly ten alphanumeric ASIN characters. The response has a `data` object with identity, title, product URL, brand, pricing, currency, rating, review count, availability, Prime indicator, categories, images, description, about text, specifications and variants. Missing optional scalar values are null.
- Search accepts a keyword of 1 to 500 characters and a positive integer page starting at 1. The response has `keyword`, `marketplace`, `page`, `total_results`, `total_products_extracted` and `products`. Search validates the keyword and visible page. Page one omits the upstream page parameter. The same item can rank on different pages as listings change.
- Both accept `us` (default), `uk`, `de`, `ca`, `fr`, `es`, `it`, `in`, `jp` and `au`. Live probes used only the US.
- Storefront accepts a US creator page at `amazon.com/shop/<creator>`. Tracking parameters are stripped. Brand stores, seller listings and individual list URLs are outside this route. The response has `storefront_url`, `total_products_extracted` and `products`. It covers distinct products visible in the initial creator feed. A valid ASIN with an image is usable even when the name, price or rating is missing. These fields remain null. No per-product enrichment runs.

Products in lists expose `asin`, `name`, `price`, `rating`, `image` and `url`. Search also includes `reviews_count`. A missing or unverified list fails without charging. Invalid inputs return 400, insufficient balance 403, rate limits 429, unusable results 502, queue overload 503 with a five-second retry and timeouts 504.

## Operations

Use `RAYOBYTE_PROXY_URL` first and `PROXY_URL` second. Each attempt has a ten-second budget including validation. No production browser is required. Three consecutive failures pause that provider for five minutes per endpoint. Queue saturation never triggers fallback. Configure `DISCORD_WEBHOOK_URL` for grouped provider, overload and outage alerts.

Product and search use [GetAnyAPI](https://getanyapi.com/docs) after both proxies fail. Configure `GETANYAPI_KEY` or its alias `ANYAPI_KEY`. The [OpenAPI schema](https://api.getanyapi.com/openapi.json) defines `amazon.product` and `amazon.search` with an Amazon URL as input. Product results must match the requested ASIN. Search returns up to 20 items per fallback request. Only US URLs document explicit page selection. Later non-US pages rely on the two proxies and return 502 without charging if both fail. The provider does not echo a page number, so US pagination relies on the submitted URL. Neither key was set locally. GetAnyAPI verification used mocks only.

GetAnyAPI's `amazon.seller_products` requires a seller ID. Creator URLs have no such identifier. Storefront uses [ScrapeCreators Amazon Shop](https://docs.scrapecreators.com/v1/amazon/shop/) with `SCRAPE_CREATORS_API_KEY` after both proxies fail. Its trending picks can be a smaller subset. One live fallback run for sydneydelrey returned 16 priced picks and cost one provider credit.

## Local verification

One sample per cell on the US site through extraction and validation, with managed fallback disabled. These timings exclude billing, queues and database work.

| Fixture | Rayobyte | Decodo |
| --- | --- | --- |
| Atomic Habits, ASIN 0735211299 | 4.400 s, ID matched | 5.344 s, ID matched |
| notebooks, page 1 without explicit upstream page | 3.365 s, 59 products | 4.678 s, 60 products |
| notebooks, page 2 | 1.742 s, 48 products | 2.338 s, 48 products |
| thehomeedit, initial storefront | 3.559 s, 289 products | 3.513 s, 289 products |

An earlier Rayobyte storefront attempt redirected after 4.376 s and was rejected. Rayobyte also failed keyword validation with an explicit page=1 twice (1.461 s and 0.663 s). With that parameter Decodo returned 48 products in 2.593 s. A second Rayobyte page-two sample returned 48 products in 1.790 s. The sydneydelrey storefront returned 357 distinct products on Rayobyte in 3.096 s, including 16 with prices. Browser probes looking for priced cards on thehomeedit timed out after 9.405 s on each proxy.

Run `node --test src/services/amazon-*.test.js` to exercise the offline tests.
