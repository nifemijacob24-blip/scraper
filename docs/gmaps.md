# Google Maps search and reviews

Both routes use the existing API key middleware. A successful fresh request costs **1 credit**, including the full batch. Simultaneous identical requests share one lookup and debit. Failures cost zero. Neither route supports pagination or result caching. Omit `cache_max_age`. Responses carry `Cache-Control: private, no-store`.

## Search

```http
GET /v1/gmaps/search?query=coffee&location=Austin%2C%20TX&limit=50
```

Supply a nonblank `query` of up to 500 characters and optionally a `location` of up to 200 characters. The integer `limit` defaults to 50 and accepts 1 through 50.

Success includes `query`, `location`, `total_results` and `listings`. Each listing has `title`, `category`, `address`, `phone`, `website`, `rating`, `reviews_count` and `location` (latitude and longitude as `lat` and `lng`). Missing optional fields are null. Public results can have a rating without a review count.

The service uses `RAYOBYTE_PROXY_URL` to fetch the public page and its matching Maps JSON preload over HTTP. It requests a single batch, validates the query and checks distinct place IDs. Plain start offsets repeated page one during testing. Missing configuration, cooldown, network failures or invalid data route search to the existing [Apify places actor](https://apify.com/compass/crawler-google-places/input-schema). Optional fields never trigger an extra lookup.

## Reviews

```http
GET /v1/gmaps/reviews?url=https%3A%2F%2Fwww.google.com%2Fmaps%2Fplace%2FSpace%2BNeedle&sort=newest&limit=10
```

URL-encode a full Google Maps place URL on google.com, www.google.com or maps.google.com. Supported forms include `/maps/place/<name>`, `/maps?cid=<decimal ID>` and `/maps/search/?api=1&query=<name>&query_place_id=<place ID>`. Expand short links before sending them. The integer `limit` defaults to 10 and accepts 1 through 10. Choose `newest` (default), `relevant`, `highest` or `lowest` for `sort`.

Success includes `place_url`, `sort`, `total_reviews_extracted` and `reviews`. Each review has `review_id`, `author_name`, `rating`, `text`, `date_text`, `likes`, `owner_response` and `photos`. A rating without written feedback has an empty text string. Missing likes remain null.

[GetAnyAPI](getanyapi.md) handles reviews when the URL supplies a place ID or CID. Name-only URLs retain the Apify reviews actor. Public place data lacked a usable review list.

## Operations

Set `APIFY_API_TOKEN` for reviews and search fallback. Both use [synchronous actor runs](https://docs.apify.com/api/v2/actor-run-sync-get-dataset-items-post) with a 9-second actor timeout and a 9.8-second HTTP deadline. Each provider attempt has a 10-second budget including validation. Queue time and sequential attempts can make total latency longer. Managed runs may incur provider costs even if the customer receives a timeout. Live actor timing and cold starts remain unverified.

Both endpoints use the shared lookup queue. Three consecutive failures pause that provider for five minutes per route. Configure `DISCORD_WEBHOOK_URL` for provider, queue and final failure alerts. Repeated alerts for the same stage and route are grouped for one minute.

Success includes `success`, `credits_remaining` and `credits_charged`. Failures include `success: false`, `error` and `credits_charged: 0`. Invalid inputs including over-limit requests return 400 before external work. Insufficient balance returns 403. Rate limits return 429, ambiguous or unusable responses including unconfirmed empty batches return 502, queue saturation returns 503 with `Retry-After: 5`, and timeouts return 504.

## Verification

Each cell represents one local attempt on the first batch, measured through validation or failure. Paid fallback was disabled. These measurements exclude API authentication and billing.

| Public fixture | Rayobyte | Decodo |
| --- | --- | --- |
| Coffee in Austin, TX, limit 50, HTTP | 4.075 s, 50 distinct listings | 1.017 s, consent redirect |
| Bookstores in New York, NY, limit 50, HTTP | 5.221 s, 50 distinct listings | 1.234 s, consent redirect |
| Space Needle, Seattle, newest 10 reviews, HTTP | 3.466 s, place matched but no list | 1.062 s, consent redirect |
| Same reviews, browser | 9.726 s, no sorted list | 2.349 s to consent, navigation stopped at 3.559 s |

Decodo is excluded from production for both routes. No browser runs in production. Apify, billing and Discord were mocked during endpoint tests. Run `node --test src/services/gmaps-search.test.js src/services/gmaps-reviews.test.js` for the offline checks.
