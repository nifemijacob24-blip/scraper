# Threads endpoints

All five routes are authenticated GET requests. A fresh user search (`/v1/threads/search/users`) costs **2 credits**. Each other Threads route costs 1 credit per fresh result. Cache hits, shared in-flight duplicates and failures cost zero. Successful responses include `success`, `credits_charged` and `credits_remaining`. Responses use `Cache-Control: private, no-store`.

## Examples

```http
GET /v1/threads/profile?handle=threads&cache_max_age=1d
GET /v1/threads/user/posts?handle=threads&trim=true
GET /v1/threads/search?query=coffee&start_date=2026-01-01&trim=true
GET /v1/threads/post?url=https%3A%2F%2Fwww.threads.com%2F%40threads%2Fpost%2FDhf5VXIpXew
GET /v1/threads/search/users?query=coffee
```

- Profile returns account fields at the top level, including username, string ID and follower count. Profile and user posts take a handle with an optional leading @.
- User posts returns `posts` from the initial public feed. The number of visible posts varies. Verified results are returned without a second request to fill the batch. Private feeds are unavailable.
- Search takes a nonblank query up to 500 characters. The [managed search API](https://docs.scrapecreators.com/v1/threads/search/) no longer supports date filtering. Optional `start_date` and `end_date` apply locally to the single returned batch, inclusive in UTC using YYYY-MM-DD. A filtered batch can be empty even if older matching posts exist.
- Post accepts full threads.com and threads.net post links, strips tracking parameters and returns `post`, `comments`, `threadItems`, `relatedPosts`, `cached` and `cached_at`. Use the full /@handle/post/code link when possible. Short /t/code links can require paid fallback if redirected. Public comments include replies visible within the returned groups.
- User search accepts a query and returns `users`. The browser reads the account search response separately from keyword search.
- Completed searches with no matches return HTTP 200 with `posts: []` or `users: []` at the usual fresh search price. Keyword search checks for a terminal page. Account search verifies the query and ranking token. Incomplete or blocked responses still use fallback.
- User posts, search and post accept `trim=true` or `false` (default). Trimmed posts retain available identifiers, caption, code, likes, timestamp, author and link. No route offers a cursor.
- Only profile and post accept `cache_max_age`. Choose 1d, 3d, 7d, 14d or 30d. Omit it for fresh requests. Provider hits do not reset the cache age.

Invalid input returns 400, low balance 403, confirmed unavailable content 404, throttling 429, extraction failure 502, local overload 503 with a five-second retry and timeouts 504. These errors include a public message and zero credits charged.

## Operations

Configure `RAYOBYTE_PROXY_URL`, `PROXY_URL` and `SCRAPE_CREATORS_API_KEY` in that order of preference. Each route uses the shared lookup and browser queues. Install Playwright Chromium on the host. The scraper skips media and reads structured data from public browser responses. Each provider has a ten-second budget, including validation. Sequential fallbacks and queue wait can increase total request time. Three consecutive failures pause a provider for five minutes on that route. The shared notifier uses `DISCORD_WEBHOOK_URL` and groups repeated warnings for 60 seconds.

## Local verification

Each cell is one isolated Chromium attempt through extraction and validation, with paid fallback disabled, fresh results and default options. These timings exclude authentication, billing and queue wait. They do not measure deployed capacity.

| Route and fixture | Rayobyte | Decodo | Result |
| --- | ---: | ---: | --- |
| Profile @threads | 4.431 s | 3.334 s | Matching profile and follower count |
| User posts @threads | 5.769 s | 3.076 s | 5 posts |
| Search coffee | 5.548 s | 4.895 s | 20 posts |
| Post @threads/Dhf5VXIpXew | 6.390 s | 3.188 s | Matching post and 25 comments including nested replies |
| Search users coffee | 7.322 s | 6.600 s | 10 users |

Direct HTTP returned no usable records. The shared profile and feed page took 3.130 s through Rayobyte and 2.773 s through Decodo. Post took 3.491 s and 2.088 s, keyword search took 2.509 s and 2.272 s, and the attempted profile search URL took 2.077 s and 2.288 s. A browser search URL with an account selector also returned post results, so user search uses the public search input instead.

Six separate ScrapeCreators calls verified response shapes at one provider credit each. They covered profile, user posts (15 posts), trimmed keyword search, user search, and post with trim on and off. Database writes and Discord delivery were mocked. Run `node --test src/services/threads-*.test.js` for the offline checks.
