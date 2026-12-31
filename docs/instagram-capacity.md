# Scaling Instagram profiles, posts and highlights

Profile and Highlights return HTTP 404 with zero credits when Instagram explicitly marks the requested handle as missing. The HTTP reader checks for the structured profile error page before launching a browser or trying another provider. An account with no highlights still returns a successful empty list. For Basic Profile and Highlights, a numeric ID remains authoritative when a handle may be stale. A missing handle alone cannot prove the ID is unavailable.

## Fresh results and optional caching

Basic Profile, Profile, User Posts and Highlights fetch fresh data by default. Without `cache_max_age`, requests skip result cache reads and writes. The profile and highlights routes also omit the cache parameter on fallback requests. Identical simultaneous requests can share one live lookup. The service keeps ID-to-handle hints for routing and verifies the ID on each fresh lookup.

Use `cache_max_age=1d`, `3d`, `7d`, `14d` or `30d` to allow cached results up to that age and save fresh results for later use. For User Posts and Tagged Posts this applies only to the first page. For example, `GET /v1/instagram/profile?handle=zuck` fetches fresh data and `GET /v1/instagram/profile?handle=zuck&cache_max_age=1d` allows a one-day-old result.

For `GET /v1/instagram/basic-profile?userId=314216&handle=zuck`, send the handle when available. A known handle lets the service read the public profile document over HTTP and check the numeric ID. Chromium handles pages that need more JSON responses. An unknown ID without a handle uses a different lookup and may need ScrapeCreators.

## Search

`GET /v1/instagram/search?q=nike` also accepts `query`. Names, handles, hashtags, keywords and places use [ScrapeCreators search](https://docs.scrapecreators.com/v1/instagram/search/) directly. Public profile data cannot supply a ranked search result. Only the search term goes to the managed service. Opt-in caching uses the local process cache.

For an explicit profile URL such as `GET /v1/instagram/search?q=https%3A%2F%2Fwww.instagram.com%2Fnike%2F`, the service checks the account through Rayobyte, then Decodo, then looks for an exact username match in managed search. This returns at most one account. Missing IDs remain unknown. Successful results with numeric IDs supply routing hints for basic profiles. A successful fresh search costs one customer credit. Cache hits and shared duplicates are free.

## Post details

`GET /v1/instagram/post?shortcode=DhGk5h5NZun` accepts a case-sensitive shortcode or an Instagram post, reel or TV URL in `shortcode`. Standard requests use Rayobyte first, Decodo second and ScrapeCreators last. The response uses `data.xdt_shortcode_media`. The public data can omit publication time, play count and detailed comments. Keep video views distinct from plays. Media URLs can expire before a cached response does.

Each proxy reads the public embed first. An incomplete Instagram embed gets one recovery attempt using structured data on the regular post page through the same proxy. Both reads share a 9.5-second network deadline. The service rejects attempts exceeding 10 seconds through validation. It checks the shortcode, media ID, owner, caption and every carousel item. A redirect or generic error advances to the next provider. An explicit media error for this shortcode leaves the proxy healthy. If both proxies independently report that error, return HTTP 404 for free. A single such response still allows recovery through the next provider. A confirmed private or copyright-blocked embed stops immediately.

Local verification used fresh standard requests with no region, trim or downloads. The following samples cover one attempt per gateway per row, including extraction and validation. These are individual timings and exclude billing.

| Shortcode and check | Rayobyte | Decodo |
| --- | --- | --- |
| `Dgtp-B-CvDK`, embed and regular page | 8.66 s, unavailable | 3.69 s, unavailable |
| `DgqQpN8GCOh`, 11-item carousel via embed | 2.14 s | 1.12 s after simulated primary failure |
| `DhGk5h5NZun`, regular video page after simulated incomplete embed | 2.55 s | 1.08 s after simulated primary failure |

Rayobyte also returned intermittent HTTP 302 redirects in separate trials. Decodo recovered the public video and carousel. One independent managed check for `Dgtp-B-CvDK` returned 404 with zero provider credits charged. All other proxy checks disabled managed requests.

Use `trim=true` for a smaller response. The public parser removes resource lists, accessibility captions, music attribution and duplicate engagement fields. A fresh post costs 1 credit, or 11 credits with `download_media=true` (1 base plus 10 per request). Cache hits, shared duplicates and failures are free. Cache keys distinguish trim, region and downloads.

A two-letter `region` or `download_media=true` selects ScrapeCreators directly for regional routing or permanent media hosting. Check [provider pricing and parameters](https://docs.scrapecreators.com/v1/instagram/post/) before enabling high-volume downloads. A single download request can consume 10 provider credits.

## Post comments

`GET /v1/instagram/post/comments?url=https%3A%2F%2Fwww.instagram.com%2Fp%2FDgqQpN8GCOh%2F` accepts a post or reel URL. Standard comments cost one customer credit per nonempty fresh page. The first page reads the public post through Rayobyte, then Decodo, with [ScrapeCreators v2](https://docs.scrapecreators.com/v2/instagram/post/comments/) as fallback. Public results can omit child counts. Missing or restricted comment data cannot establish an empty page.

Set `include_replies=true` to request replies directly from the managed service. A nonempty fresh page costs 15 customer credits total even when no comment has replies. Empty pages, failures, cache hits and simultaneous duplicates are free. Only the first page can use opt-in caching. Requests with and without replies have separate cache entries.

Pass the URL-encoded `cursor` back with the same URL and reply setting. Stop at a null cursor. The public web cursor can replay comments in the managed API, so the first continuation uses public comment IDs to locate the boundary. It may require two managed requests for one customer page. Later cursors use the provider directly. If the original sequence changes or disappears, HTTP 409 tells the client to restart without a cursor. A rejected cursor returns HTTP 400.

When a managed comments response reports zero remaining credits or HTTP 402, this process pauses paid comments calls for five minutes. A completed page still goes through normal billing. During the pause, public first pages and eligible cache hits remain available. Requests that need another paid call return HTTP 503 with zero customer credits charged. The next managed request after the pause can try again.

## Reel transcripts

`GET /v1/instagram/transcript?shortcode=DHsD6HGqJhp` accepts the same shortcode and URL forms as post details. It returns `data.shortcode` and `data.transcripts`, with an ID, type and spoken text per video. A fresh successful request costs one customer credit. Cache reads and writes require `cache_max_age`. Simultaneous identical requests share work.

Set `OPENAI_API_KEY` in Azure to enable Whisper. The server downloads a public MP4 through Decodo or Rayobyte and sends the entire file to OpenAI for paid transcription. The B1 limits are one active video job, two waiting, a 30-second download timeout, 24 MiB per video and a two-minute duration limit for this path. Media stays in memory. Downloads can use substantial proxy bandwidth.

ScrapeCreators v2 handles carousels, unknown or longer durations, missing OpenAI configuration, failed retrieval and failed transcription. Long transcription is not explicitly enabled. A failed Whisper attempt followed by managed recovery may incur both provider costs. Confirmed image-only posts return 422. No usable speech means no customer debit. Never use a post description as a speech transcript.

## User highlights

`GET /v1/instagram/user/highlights?handle=instagram` accepts a handle, a profile URL, the `username` alias or a numeric `user_id`. Include a handle with the ID when possible. An ID without a known handle goes directly to ScrapeCreators.

The service checks public HTML through Rayobyte and then Decodo. It requires a complete list before returning `highlights_count` and `highlights`. Both cover fields use the available cropped thumbnail. Missing or paginated lists may require ScrapeCreators. This endpoint lists reels and does not retrieve individual stories. Fresh results cost one customer credit, including fallback results.

## Tagged posts

`GET /v1/instagram/user/tagged-posts?user_id=25025320` lists posts that tag the specified account. Keep `user_id` as a numeric string. Each post's author can be a different account. When `has_more` is true, send the same ID and the URL-encoded `cursor` from the previous response. If the cursor expires, start again without it.

Instagram redirected both public tagged-page checks to login. The public profile grid only supplied the account's own posts. Every uncached page therefore calls [ScrapeCreators Tagged Posts](https://docs.scrapecreators.com/v1/instagram/user/tagged-posts/) directly using `SCRAPE_CREATORS_API_KEY`. The two live checks used one provider credit per page. Each successful fresh page costs one customer credit. Only the first page supports opt-in local caching. Cache hits, shared duplicates and failed requests cost zero.

## User posts

`GET /v1/instagram/user/posts?handle=zuck` accepts `handle` or `username`, including an Instagram profile URL. Pass `trim=true` for fewer fields. Results include `user`, `post_count`, `posts`, `has_more` and `next_cursor`. Send the exact URL-encoded `next_cursor` as `cursor` or `next_max_id` with the same handle on the next request. HTTP 409 means the timeline changed and the client should restart without a cursor.

Basic Profile, Profile and User Posts each cost one customer credit per successful fresh lookup. Cached results, shared in-flight duplicates and failures cost zero. Each newly fetched page is a separate lookup, even if it takes multiple provider calls.

Fresh first-page lookups try Rayobyte when configured, Decodo, then ScrapeCreators. The public grid can omit like counts, comments, play counts, timestamps, full carousel content and video URLs. Cursor requests always use ScrapeCreators, even with `cache_max_age`. User Posts no longer reads or writes post history on disk.

Public page cursors differ from [ScrapeCreators v2 cursors](https://docs.scrapecreators.com/v2/instagram/user/posts/). Each request with a public first-page cursor can cost two provider credits to locate the boundary and fetch the next page. Customers pay one credit per successful fresh page.

## Per-process settings

Leave `PROXY_URL` unchanged. Set `RAYOBYTE_PROXY_URL` in the local environment and Azure App Service settings and restart the app. Use the HTTP gateway, port and proxy credentials from [Rayobyte Proxy Access](https://docs.rayobyte.com/proxies/authentication/). URL-encode special characters in each credential. Example for a residential gateway:

```dotenv
RAYOBYTE_PROXY_URL=http://USERNAME:PASSWORD@us-east.gw.rayobyte.com:8000
```

Rayobyte takes priority over the legacy `OXYLABS_PROXY_URL` setting. Only one backup is used. If neither is set, failed Decodo lookups go directly to ScrapeCreators. Three consecutive failures pause that provider for five minutes for that lookup mode. Both proxies use the same extractor. Local queue saturation returns a retry response without consuming the backup or managed API.

`GET /v1/instagram/profile?handle=zuck` accepts a handle or profile URL through `username`, `user` or `handle`. It returns public metadata and recent posts in `user.edge_owner_to_timeline_media.edges`. The cursor comes from the source timeline. Public posts may lack engagement counts or video URLs. The trimmed and untrimmed results have separate cache entries. Fresh lookups cost one credit. Local hits, matching in-flight requests and zero-credit fallback responses are free.

Both routes share the following queues and proxy configuration. For the Decodo residential gateway, set `IG_BASIC_DECODO_PORT=7000` in the local environment or Azure App Service application settings. It reuses the credentials in `PROXY_URL` when the hostname is `gate.decodo.com`. Omit this setting to use the shared port. Restart the app after a change. See [Decodo gateway documentation](https://decodo.com/faq/getting-started/what-are-backconnect-proxies).

| Environment variable | Default | Effect |
| --- | ---: | --- |
| IG_BASIC_CONCURRENCY | 16 | Maximum active distinct lookups, including provider and credit processing |
| IG_BASIC_QUEUE_LIMIT | 16 | Maximum additional distinct lookups waiting for a slot |
| IG_BASIC_QUEUE_WAIT_MS | 10000 | Maximum wait for each queue, in milliseconds |
| IG_BASIC_BROWSER_CONCURRENCY | 1 | Maximum browser launches running at once within the active lookups, with up to four waiting |

Restart the process after changing settings. Authentication runs before the queue. Cache hits and matching in-flight lookups do not use another slot. Local overload returns HTTP 503 with `Retry-After: 5` and zero credits charged. Clients should retry after that delay with a small random offset and a bounded retry count. Increasing the queue absorbs bursts but cannot increase sustained throughput.

## Reproduce the offline check

Run `npm test`, then `npm run bench:instagram -- 150 5000`. The benchmark sends 150 unique lookups evenly over one minute, simulates a five-second delay for each page and runs the real document parser. It waits for outstanding requests to finish. It reads exported environment variables from the shell. It does not load credentials from .env or exercise Instagram, your proxy, browsers, authentication, billing or paid providers.

## Set a production target

Start with ordinary traffic on one instance. Track successful fresh profiles per minute, 95th percentile latency, 503s, browser use, fallback charges and CPU and memory. Separate ID-only traffic and cache hits from fresh handle lookups. Check provider usage against costs before increasing capacity.

## Single Azure B1 instance

Follow the [shared B1 budget](../AGENTS.md#azure-app-service-basic-b1-resource-budget). Rebuilt Instagram and YouTube endpoints share lookup slots. They share 64 MiB of serialized result data and keys with the universal cache, with a combined ceiling of 4,096 entries. The least recently used entries can be evicted before their requested maximum age. Earlier eviction means more fresh requests and potentially more provider calls.

Use these values if existing Azure environment settings override the defaults.

```dotenv
IG_BASIC_CONCURRENCY=16
IG_BASIC_QUEUE_LIMIT=16
IG_BASIC_QUEUE_WAIT_MS=10000
IG_BASIC_BROWSER_CONCURRENCY=1
```

Run `node scripts/benchmark-shared-lookups.js 150` for a two-minute offline Instagram and YouTube workload. The Basic tier supports up to three instances. Scaling out creates independent caches and queues and can duplicate paid work across instances. Verify the actual instance count and deployment metrics before raising the defaults.
