# YouTube channel videos

`GET /v1/youtube/channel/videos` lists uploads in the channel's Videos tab. Use the existing API key header or Bearer authentication.

```http
GET /v1/youtube/channel/videos?handle=YouTube
GET /v1/youtube/channel/videos?channelId=UCBR8-60-B28hp2BmDPdntcQ&sort=popular&cache_max_age=1d
GET /v1/youtube/channel/videos?handle=YouTube&sort=oldest
```

Supply a `channelId` or a `handle` with or without @. The ID takes precedence. Sort options are `latest` (default), `popular` and `oldest`. The alias `newest` selects latest. The legacy flags `includeExtras` and `is_paid_promotions` accept true or false. As in the previous implementation, neither enriches nor filters results. Neither adds a charge.

Success includes `success`, `found`, `videos`, `continuationToken`, `credits_remaining` and `credits_charged`. Each video has `id`, `url`, `title`, `views`, `lengthText` and `publishedTime`. View counts from compact public labels are approximate. Missing statistics and times are null. Explicit empty feeds return an empty array. Confirmed unavailable channels return 404.

## Pagination and cost

Pass the entire returned token in `continuationToken` or `cursor` using URL encoding. Keep the same identifier and sort for every page. Stop at null. For a 400 pagination error, omit the token and request a fresh first page. Tokens bind the source and ordering and carry the preceding page's IDs for overlap detection. No video history is stored on the server.

- A validated fresh page costs one customer credit. Shared duplicates, cache hits and failures cost zero. A positive balance is required.
- Only the first page supports optional `cache_max_age` values of `1d`, `3d`, `7d`, `14d` or `30d`. Omit the option for fresh results.
- Public pages use Decodo then Rayobyte with the [channel proxy settings](youtube-channel.md). The scraper reads the selected Videos tab and its own sort and continuation commands. The public request deadline is 12 seconds per proxy.
- The last fallback uses `GETANYAPI_KEY` and [GetAnyAPI channel videos](https://getanyapi.com/api/youtube/channel-videos), advertised from $0.0005 per request. Its timeout is 20 seconds. Public continuations stay on public proxies. Managed continuations and legacy raw cursors require GetAnyAPI. Mixing sources could repeat or skip uploads.
- Set a stable, private `YOUTUBE_CURSOR_SECRET` in Azure settings for tokens to survive restarts and work across instances. Without it the process uses a temporary signing key. Upstream tokens can still expire.
- The shared queue returns 503 with a five-second retry delay on saturation. Provider warnings and final failures are grouped separately by stage for this endpoint.

The morning runner includes `src/services/youtube-channel-videos.test.js`. Live provider checks are separate and consume proxy bandwidth or managed requests.
