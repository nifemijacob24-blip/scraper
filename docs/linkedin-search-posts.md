# LinkedIn post search

Send an authenticated `GET /v1/linkedin/search/posts?query=shopify&date_posted=last-day`. Supply a nonempty query. Optional date_posted values are last-hour, last-day, last-week, last-month and last-year. The legacy trim option accepts true or false and is forwarded when supplied. Its effect was not verified live.

Start without cursor. While has_more is true, pass the returned cursor unchanged with the same query and filters. The last allowed request cursor is 11. Omit cursor to restart. This endpoint rejects cache_max_age and keeps no result cache or post history.

The response includes success, credits_remaining, credits_charged, query, cursor, has_more and posts. Posts include url, date_published, text, media_url, images, author, stats and sample_comments. Missing counts are null. Fresh pages cost one customer credit. Concurrent duplicates sharing a lookup, provider cache hits and failures are free.

[ScrapeCreators](https://docs.scrapecreators.com/v1/linkedin/search/posts/) is the only provider. Set SCRAPE_CREATORS_API_KEY. The HTTP timeout is 9.8 seconds. Three consecutive temporary failures pause the provider for five minutes. Discord warnings and final failures are grouped separately.

Invalid input returns 400, insufficient balance 403, unavailable results 404, rate limits 429, invalid upstream data 502, overload 503 and timeout 504.

## Local verification

Run `node --test src/services/linkedin-search-posts.test.js` offline. Public first-page checks used shopify without date filters. Each cell is one attempt.

| Method | Decodo | Rayobyte |
| --- | --- | --- |
| LinkedIn HTTP | Timeout 9.414 s | Challenge 1.856 s |
| LinkedIn Playwright | Timeout 9.213 s | Login page 6.903 s |
| Google indexed links | No post links 2.002 s | No post links 2.200 s |

A prior Decodo browser launch timed out at 7.024 s. Initial Google checks took 1.872 s and 1.842 s respectively and only exposed a search link.

Managed first-page checks returned ten validated posts and cursor 2 for shopify with last-day in 8.798 s, reporting one credit. The last-hour check returned 404 in 1.484 s. Unfiltered shopify and ai agents with trim=true timed out at 9.711 s and 9.718 s. Failed-call billing was not confirmed. Pagination was tested offline. Timings exclude the customer HTTP and database layers.
