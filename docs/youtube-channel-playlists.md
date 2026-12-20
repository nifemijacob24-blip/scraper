# YouTube channel playlists

Use the existing API key header or Bearer authentication with `GET /v1/youtube/channel/playlists`.

```http
GET /v1/youtube/channel/playlists?handle=YouTube
GET /v1/youtube/channel/playlists?channelId=UCBR8-60-B28hp2BmDPdntcQ&cache_max_age=1d
```

Pass a channel ID or a handle with or without @. The ID takes precedence. The response includes `success`, `credits_remaining`, `credits_charged`, `playlists` and `continuationToken`.

Each playlist has `type`, `id`, `title`, `thumbnail`, `playlistUrl`, `videoId`, `videoUrl`, `videoCount` and `channel`. Channel fields include `id`, `title`, `handle` and `channelUrl`. The video fields describe the preview video. Unavailable counts or preview fields are null. Only an explicit empty state on the public Playlists tab or a validated empty managed response can return an empty list.

## Cost and pagination

The rebuilt endpoint charges one customer credit per fresh page, down from two. Cache hits, simultaneous duplicates and failures cost zero. The default is fresh. Allow first-page caching with `cache_max_age=1d`, `3d`, `7d`, `14d` or `30d`. Cursor pages never use the result cache.

Send the previous response's entire URL-encoded token as `continuationToken` or `cursor` with the same channel identifier. Stop at null. If the token expires or the page overlaps the previous one, restart without a token or cache option. Video tokens and playlist tokens are separate. The same private `YOUTUBE_CURSOR_SECRET` supports both across server restarts. Without that setting, the signing key lasts only for the current process.

## Operations

Public requests use the [channel proxy configuration](youtube-channel.md) and read the selected Playlists tab. Decodo runs first, followed by Rayobyte. Each public attempt has a 12-second deadline and 4 MiB size cap. The [ScrapeCreators playlist API](https://docs.scrapecreators.com/v1/youtube/channel/playlists/) is the last fallback and costs one provider credit per fresh request. It uses `SCRAPE_CREATORS_API_KEY` and a 15-second timeout.

Public continuations stay on the public proxies. Legacy raw tokens and continuations originating from ScrapeCreators require that provider. The service shares the lookup queue and returns HTTP 503 with a five-second retry delay on saturation. Discord groups provider and final failure alerts separately.

The daily offline runner includes `src/services/youtube-channel-playlists.test.js`. Run `npm run test:morning -- --dry-run` to verify coverage without Discord delivery.
