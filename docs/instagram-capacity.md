# Scaling Instagram profiles, posts and highlights

## Fresh results and optional caching

Basic Profile, Profile, User Posts and Highlights fetch fresh data by default. Without `cache_max_age`, requests skip result cache reads and writes. The profile and highlights routes also omit the cache parameter on fallback requests. Identical simultaneous requests can share one live lookup. The service keeps ID-to-handle hints for routing and verifies the ID on each fresh lookup.

Use `cache_max_age=1d`, `3d`, `7d`, `14d` or `30d` to allow cached results up to that age and save fresh results for later use. For User Posts and Tagged Posts this applies only to the first page. For example, `GET /v1/instagram/profile?handle=zuck` fetches fresh data and `GET /v1/instagram/profile?handle=zuck&cache_max_age=1d` allows a one-day-old result.

For `GET /v1/instagram/basic-profile?userId=314216&handle=zuck`, send the handle when available. A known handle lets the service read the public profile document over HTTP and check the numeric ID. Chromium handles pages that need more JSON responses. An unknown ID without a handle uses a different lookup and may need ScrapeCreators.

## Search

`GET /v1/instagram/search?q=nike` also accepts `query`. Names, handles, hashtags, keywords and places use [ScrapeCreators search](https://docs.scrapecreators.com/v1/instagram/search/) directly. Public profile data cannot supply a ranked search result. Only the search term goes to the managed service. Opt-in caching uses the local process cache.

For an explicit profile URL such as `GET /v1/instagram/search?q=https%3A%2F%2Fwww.instagram.com%2Fnike%2F`, the service checks the account through Decodo, then Rayobyte, then looks for an exact username match in managed search. This returns at most one account. Missing IDs remain unknown. Successful results with numeric IDs supply routing hints for basic profiles. A successful fresh search costs one customer credit. Cache hits and shared duplicates are free.

## Post details

`GET /v1/instagram/post?shortcode=DhGk5h5NZun` accepts a case-sensitive shortcode or an Instagram post, reel or TV URL in `shortcode`. Standard requests read the public embed via Decodo, then Rayobyte. The response uses `data.xdt_shortcode_media`. Missing or invalid embeds go to ScrapeCreators. The embed can omit publication time, play count and detailed comments. Keep video views distinct from plays. Media URLs can expire before a cached response does.

Use `trim=true` for a smaller response. The public parser removes resource lists, accessibility captions, music attribution and duplicate engagement fields. A fresh post costs 1 credit, or 11 credits with `download_media=true` (1 base plus 10 per request). Cache hits, shared duplicates and failures are free. Cache keys distinguish trim, region and downloads.

A two-letter `region` or `download_media=true` selects ScrapeCreators directly for regional routing or permanent media hosting. Check [provider pricing and parameters](https://docs.scrapecreators.com/v1/instagram/post/) before enabling high-volume downloads. A single download request can consume 10 provider credits.

## Post comments

`GET /v1/instagram/post/comments?url=https%3A%2F%2Fwww.instagram.com%2Fp%2FDgqQpN8GCOh%2F` accepts a post or reel URL. Standard comments cost one customer credit per nonempty fresh page. The first page reads the public post through Decodo, then Rayobyte, with [ScrapeCreators v2](https://docs.scrapecreators.com/v2/instagram/post/comments/) as fallback. Public results can omit child counts. Missing or restricted comment data cannot establish an empty page.

Set `include_replies=true` to request replies directly from the managed service. A nonempty fresh page costs 15 customer credits total even when no comment has replies. Empty pages, failures, cache hits and simultaneous duplicates are free. Only the first page can use opt-in caching. Requests with and without replies have separate cache entries.

Pass the URL-encoded `cursor` back with the same URL and reply setting. Stop at a null cursor. The public web cursor can replay comments in the managed API, so the first continuation uses public comment IDs to locate the boundary. It may require two managed requests for one customer page. Later cursors use the provider directly. If the boundary disappears, HTTP 409 tells the client to restart without a cursor. A rejected cursor returns HTTP 400.

## Reel transcripts

`GET /v1/instagram/transcript?shortcode=DHsD6HGqJhp` accepts the same shortcode and URL forms as post details. It returns `data.shortcode` and `data.transcripts`, with an ID, type and spoken text per video. A fresh successful request costs one customer credit. Cache reads and writes require `cache_max_age`. Simultaneous identical requests share work.

Set `OPENAI_API_KEY` in Azure to enable Whisper. The server downloads a public MP4 through Decodo or Rayobyte and sends the entire file to OpenAI for paid transcription. The B1 limits are two active video jobs, four waiting, a 30-second download timeout, 24 MiB per video and a two-minute duration limit for this path. Media stays in memory. Downloads can use substantial proxy bandwidth.

ScrapeCreators v2 handles carousels, unknown or longer durations, missing OpenAI configuration, failed retrieval and failed transcription. Long transcription is not explicitly enabled. A failed Whisper attempt followed by managed recovery may incur both provider costs. Confirmed image-only posts return 422. No usable speech means no customer debit. Never use a post description as a speech transcript.

## User highlights

`GET /v1/instagram/user/highlights?handle=instagram` accepts a handle, a profile URL, the `username` alias or a numeric `user_id`. Include a handle with the ID when possible. An ID without a known handle goes directly to ScrapeCreators.

The service checks public HTML through Decodo and then Rayobyte. It requires a complete list before returning `highlights_count` and `highlights`. Both cover fields use the available cropped thumbnail. Missing or paginated lists may require ScrapeCreators. This endpoint lists reels and does not retrieve individual stories. Fresh results cost one customer credit, including fallback results.

## Tagged posts

`GET /v1/instagram/user/tagged-posts?user_id=25025320` lists posts that tag the specified account. Keep `user_id` as a numeric string. Each post's author can be a different account. When `has_more` is true, send the same ID and the URL-encoded `cursor` from the previous response. If the cursor expires, start again without it.

Instagram redirected both public tagged-page checks to login. The public profile grid only supplied the account's own posts. Every uncached page therefore calls [ScrapeCreators Tagged Posts](https://docs.scrapecreators.com/v1/instagram/user/tagged-posts/) directly using `SCRAPE_CREATORS_API_KEY`. The two live checks used one provider credit per page. Each successful fresh page costs one customer credit. Only the first page supports opt-in local caching. Cache hits, shared duplicates and failed requests cost zero.

## User posts

`GET /v1/instagram/user/posts?handle=zuck` accepts `handle` or `username`, including an Instagram profile URL. Pass `trim=true` for fewer fields. Results include `user`, `post_count`, `posts`, `has_more` and `next_cursor`. Send the exact URL-encoded `next_cursor` as `cursor` or `next_max_id` with the same handle on the next request. HTTP 409 means the timeline changed and the client should restart without a cursor.

Basic Profile, Profile and User Posts each cost one customer credit per successful fresh lookup. Cached results, shared in-flight duplicates and failures cost zero. Each newly fetched page is a separate lookup, even if it takes multiple provider calls.

Fresh first-page lookups try Decodo, Rayobyte when configured, then ScrapeCreators. The public grid can omit like counts, comments, play counts, timestamps, full carousel content and video URLs. Cursor requests always use ScrapeCreators, even with `cache_max_age`. User Posts no longer reads or writes post history on disk.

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
| IG_BASIC_QUEUE_LIMIT | 32 | Maximum additional distinct lookups waiting for a slot |
| IG_BASIC_QUEUE_WAIT_MS | 10000 | Maximum wait for each queue, in milliseconds |
| IG_BASIC_BROWSER_CONCURRENCY | 2 | Maximum browser launches running at once within the active lookups |

Restart the process after changing settings. Authentication runs before the queue. Cache hits and matching in-flight lookups do not use another slot. Local overload returns HTTP 503 with `Retry-After: 5` and zero credits charged. Clients should retry after that delay with a small random offset and a bounded retry count. Increasing the queue absorbs bursts but cannot increase sustained throughput.

## Reproduce the offline check

Run `npm test`, then `npm run bench:instagram -- 150 5000`. The benchmark sends 150 unique lookups evenly over one minute, simulates a five-second delay for each page and runs the real document parser. It waits for outstanding requests to finish. It reads exported environment variables from the shell. It does not load credentials from .env or exercise Instagram, your proxy, browsers, authentication, billing or paid providers.

## Set a production target

Start with ordinary traffic on one instance. Track successful fresh profiles per minute, 95th percentile latency, 503s, browser use, fallback charges and CPU and memory. Separate ID-only traffic and cache hits from fresh handle lookups. Check provider usage against costs before increasing capacity.

## Azure App Service B1 trial for 500 fresh profiles per minute

The [Basic plan limit](https://learn.microsoft.com/en-us/azure/azure-resource-manager/management/azure-subscription-service-limits#app-service-limits) is three instances. Check the actual running count in Azure. At 500 fresh requests per minute and five seconds per lookup, average demand is about 42 simultaneous lookups. With 20 slots on each of three instances, the expected occupancy is about 70% if traffic is evenly distributed. An average of 7.2 seconds would exhaust that capacity.

Trial settings for one B1 process serving one third of the traffic follow. Test with ordinary traffic before increasing the running instance count. Browser fallback is limited to one concurrent browser because memory is shared with the other endpoints.

```dotenv
IG_BASIC_CONCURRENCY=20
IG_BASIC_QUEUE_LIMIT=32
IG_BASIC_QUEUE_WAIT_MS=10000
IG_BASIC_BROWSER_CONCURRENCY=1
```

To repeat the offline trials, set these variables in a fresh PowerShell session.

```powershell
$env:IG_BASIC_BROWSER_CONCURRENCY = '1'
$env:IG_BASIC_CONCURRENCY = '20'
npm.cmd run bench:instagram -- 167 5000
$env:IG_BASIC_CONCURRENCY = '60'
npm.cmd run bench:instagram -- 500 5000
```

The second run models all traffic on a single local process. It does not emulate Azure hardware. The reported CPU and memory values apply only to the process running the test. Check proxy bandwidth, fallback frequency and database latency on the deployed endpoint. Debits for a single customer run in sequence within each process. Check performance with both one large customer and several customers.

Caches, queues, learned handles and cooldowns live within each process. Send the handle with each request when available. Use shared caching and deduplication if repeated lookups across replicas become costly.
