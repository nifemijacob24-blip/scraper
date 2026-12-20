# YouTube channel Shorts

Use the existing API key or Bearer authentication with `GET /v1/youtube/channel/shorts`. Supply a handle with or without @, or a channel ID. The ID takes precedence. Sort by `newest` (default, alias `latest`) or `popular`.

```http
GET /v1/youtube/channel/shorts?handle=YouTube
GET /v1/youtube/channel/shorts?channelId=UCBR8-60-B28hp2BmDPdntcQ&sort=popular
```

Success returns `success`, `credits_remaining`, `credits_charged`, `shorts` and `continuationToken`. Each Short includes `type`, `id`, `url`, `title`, `thumbnail`, `viewCountText` and `viewCountInt`. The public tab provides compact view labels, so their numeric values are approximate. Unavailable counts are null.

The public tab generally omits descriptions, likes, comments, publication timestamps, genre and duration. Those fields remain null unless supplied by the provider. The scraper does not make a request per video to fill them.

## Billing and pagination

Fresh pages cost one customer credit each, down from two. A positive balance is required. Shared duplicates, cache hits and failures cost zero. Without `cache_max_age`, results are fresh. The first page supports optional caching for `1d`, `3d`, `7d`, `14d` or `30d`. Cursor pages never use the result cache.

Send the entire URL-encoded token as `continuationToken` or `cursor` with the same channel and sort. Stop at null. On an expired cursor or overlapping page, restart without the cursor and cache option. The shared `YOUTUBE_CURSOR_SECRET` keeps tokens valid across process restarts. Without it a restart invalidates issued tokens.

## Operations

Public requests read the selected Shorts tab and its own sort or next-page commands. Decodo and Rayobyte use the [US English proxy configuration](youtube-channel-community-posts.md) with a 12-second deadline per attempt and a 4 MiB response cap. The [ScrapeCreators Shorts API](https://docs.scrapecreators.com/v1/youtube/channel/shorts/) uses `SCRAPE_CREATORS_API_KEY` as the last fallback. Its published cost is one provider credit per request. Managed and legacy raw cursors require the managed provider. Public cursors stay on the public proxies.

The daily offline runner includes `src/services/youtube-channel-shorts.test.js`. For a metered proxy check, run `node scripts/time-youtube-channel.js shorts YouTube newest 2`. This isolates each proxy, disables managed fallback and uses simulated billing. Timings include extraction, validation and cursor creation. They exclude real authentication, database and HTTP response latency.

## Shared queue capacity

Use `node scripts/benchmark-shared-lookups.js 150` for a local two-minute simulation. It alternates fresh Instagram profile and YouTube Shorts lookups, with five-second and three-second simulated upstream delays respectively. Ten percent retry on the backup. Each debit has a simulated 100 ms delay. The test uses the real shared queue and parsers, with synthetic responses and no live external calls.

At the [single B1 defaults](../AGENTS.md#azure-app-service-basic-b1-resource-budget) of 16 active requests, 16 waiting and a 10-second queue timeout, the local simulation completed all 300 requests, including 150 completions in the second minute. The 95th percentile took 10.21 seconds. The run took 126.22 seconds including drain and averaged 0.07 CPU cores with peak process RSS of 375 MiB. It did not exercise browsers or media jobs. Production throughput depends on the deployed instance, network, database, fallback rates, browser usage and traffic mix.
