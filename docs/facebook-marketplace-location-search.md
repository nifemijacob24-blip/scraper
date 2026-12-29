# Facebook Marketplace location search

Send `GET /v1/facebook/marketplace/location/search?query=Austin` with your API key in the `x-api-key` header.

The only required parameter is `query`. Supply a single nonempty place name or postal code up to 500 characters. Leading and trailing whitespace is removed. Omit `cache_max_age`, `cursor` and `page`. This is a fresh, single-page search.

The response contains `success`, `credits_remaining`, `credits_charged`, the trimmed `query` and an ordered `locations` array. Each suggestion includes `name`, `subtitle`, `page_id` as a string, numeric `latitude` and `longitude`, `city`, `postal_code` and `multi_line_address` as an array of strings. Check the city and subtitle before using the coordinates as `lat` and `lng` in Marketplace search. Several places can share the same name.

A validated fresh lookup costs one customer credit, including an explicit empty result. Concurrent duplicates, provider cache hits and failures cost zero. The service requires a positive balance and stores no results.

## Provider and limits

ScrapeCreators is the only production provider. Configure `SCRAPE_CREATORS_API_KEY`. One live Austin query returned ten suggestions and cost one provider credit. The public Austin Marketplace document contained listings without a suggestion list. Neither proxy returned validated suggestions from the location picker within the ten-second budget. The service skips both proxy paths, uses the shared lookup queue and checks elapsed time through response validation.

Invalid queries and unsupported options return 400. Insufficient balance returns 403. Unavailable content returns 404. Retry after rate limits (429), temporary failures (502) or timeouts (504). On queue overload (503), wait five seconds.

Run `node --test src/services/facebook-marketplace-location-search.test.js` for offline checks. The morning suite discovers this file automatically.
