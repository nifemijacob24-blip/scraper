# Facebook profile photos

`GET /v1/facebook/profile/photos?handle=pacemorby`

Send a page handle, optionally prefixed with `@`, or a Facebook page URL in `url`.
A nonempty `handle` takes precedence. The page URL can end in `/photos/`.
Use the same profile for every page. While `has_more` is true, send both `cursor` and `next_page_id` from the previous response, URL-encoded once. Omit both to restart.

A fresh successful page costs one customer credit. Simultaneous duplicates sharing the lookup, provider cache hits and failures cost zero. The endpoint rejects `cache_max_age` and stores no pages.

The response includes `success`, `credits_remaining`, `credits_charged`, the normalized profile `url`, both pagination tokens, `has_more`, `total_returned` and `photos`.
Each photo has a string `id`, a Facebook `url`, an accessibility `caption`, `thumbnail`, `high_res_image` and `dimensions` with width and height. Missing optional fields are null. At least one image URL is required.

## Retrieval and verification

The first page uses HTTP through Rayobyte, then Decodo, then ScrapeCreators. Each attempt has a ten-second ceiling. Only the same photos path on Facebook's web subdomain can be followed from the www host. Missing or mismatched public collections, duplicate IDs and invalid photo links trigger fallback.

Cursor pages use [ScrapeCreators profile photos](https://docs.scrapecreators.com/v1/facebook/profile/photos/) directly. Testing the public URL with both tokens returned page one with the same cursor on both proxies. No browser runs in production.

Live checks for `pacemorby` used one sample per proxy per row, with paid fallback disabled.

| Check | Decodo | Rayobyte | Outcome |
| --- | ---: | ---: | --- |
| Public first page through final validation | 4.494 s | 3.213 s | Eight identical ordered IDs with thumbnails, full images and dimensions |
| Public URL with cursor and collection ID | 2.434 s | 0.971 s | All eight IDs repeated |
| Browser continuation attempt | 9.761 s | 9.728 s | No usable next page |

One managed request with the Decodo first-page tokens returned eight more photos with zero overlapping IDs and cost one provider credit. These are local retrieval measurements and exclude API authentication, queues and billing.

Run `node --test src/services/facebook-profile-photos.test.js` for offline coverage.
