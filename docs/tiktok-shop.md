# TikTok Shop

All four authenticated GET routes charge one customer credit per successful fresh result, including each page. Failures, cache hits reported by the provider and concurrent requests sharing a lookup cost zero. Requests bypass the universal cache. The routes reject `cache_max_age` and save no product or review history.

| Endpoint | Inputs | Response fields |
| --- | --- | --- |
| `/v1/tiktok/product` | Product `url` | URL, region, categories, product details, SKUs, shop and related videos |
| `/v1/tiktok/shop/product/reviews` | Product `url` or `product_id`, optional `page` | `has_more`, `total_reviews`, summary and reviews |
| `/v1/tiktok/shop/products` | Store `url`, optional `sort_by` and `cursor` | URL, sort order, region, `shopInfo`, products, `has_more` and cursor |
| `/v1/tiktok/shop/search` | `query` up to 500 characters, optional `page` | Query, `total_products` and products |

All routes accept a two-letter `region`, defaulting to US. Non-US availability varies. Use full product or store URLs and encode query values once. Product and seller IDs are strings. Both review identifiers must match when supplied together. Missing optional counts return null.

## Examples

- `/v1/tiktok/product?url=https%3A%2F%2Fwww.tiktok.com%2Fshop%2Fpdp%2Fcat-nail-clipper-by-potaroma-adjustable-sizes-built-in-file-safe-for-kittens-cats%2F1731578642912612516`
- `/v1/tiktok/shop/product/reviews?product_id=1731578642912612516&page=1`
- `/v1/tiktok/shop/products?url=https%3A%2F%2Fwww.tiktok.com%2Fshop%2Fstore%2Fgoli-nutrition%2F7495794203056835079&sort_by=new_releases`
- `/v1/tiktok/shop/search?query=shoes&region=US&page=1`

For stores, use `top` (default) or `new_releases`. Keep the same store, sort and region when sending the returned cursor. Stop when `has_more` is false. For reviews and search, increment the page number from 1. Results can shift between requests. When merging pages, deduplicate reviews by `id` and products by `product_id`. Search totals can vary per page.

## Operations and verification

All four routes use [GetAnyAPI](getanyapi.md) with the shared lookup queue. Product search retains ScrapeCreators for later pages and unsupported countries. Store product cursors are opaque.

One local public HTTP sample per fixture and proxy, in Rayobyte then Decodo order. Times measure retrieval through failure detection and exclude API and billing latency.

| First-page fixture | Rayobyte | Decodo | Public result |
| --- | ---: | ---: | --- |
| Product 1729587769570529799, earlier check | 3.942 s | 2.923 s | No product data. Browser attempts also failed at 4.942 s and 5.003 s. |
| Product 1731578642912612516, reviews | 2.118 s | 1.777 s | Challenge |
| Store 7495794203056835079 | 1.287 s | 0.757 s | Redirect to 404 |
| Search /shop/s/shoes | 0.672 s | 0.717 s | Challenge |
| Search /shop/search?q=shoes | 0.583 s | 0.716 s | Redirect to 404 |

Live US managed verification used eight credits this round. The previous product check cost one credit and returned the matching product ID in 6.221 s. Reviews returned 10 per page with three shared IDs across pages 1 and 2. A separate URL lookup returned 10 reviews. Store top pages returned 20 products each with zero overlap. New releases returned 20 on page one. Search returned 30 then 24 products with five IDs present on both pages. No external test alerts were sent.

The offline tests are `src/services/tiktok-product.test.js` and the three `src/services/tiktok-shop-*.test.js` files.
