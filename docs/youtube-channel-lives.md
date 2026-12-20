# YouTube channel live streams

Use `GET /v1/youtube/channel/lives` with the usual API key or Bearer header. Pass a handle with or without @, or a channel ID. The ID takes precedence.

```http
GET /v1/youtube/channel/lives?handle=NASA
GET /v1/youtube/channel/lives?channelId=UCLA_DiR1FfKNvjuUpBHmylQ
```

The endpoint follows the public Live tab in its displayed order. A response contains `success`, `credits_remaining`, `credits_charged`, `lives` and `continuationToken`. Each item includes `type`, `id`, `url`, `title`, `thumbnail`, `channel`, `viewCountText`, `viewCountInt`, `publishedTimeText`, `publishedTime`, `lengthText`, `lengthSeconds` and `badges`.

| Stream | Typical lengthText | What viewCountInt measures |
| --- | --- | --- |
| Scheduled | Upcoming | People waiting |
| Broadcasting | LIVE | Current viewers |
| Replay | 1:01:45 | Recorded views |

Check `viewCountText` for the original label. Abbreviated counts are approximate. Missing counts, durations and absolute timestamps are null. A relative time or a scheduled time without a timezone stays in `publishedTimeText`. An explicit empty Live tab can return an empty list. An incomplete or unrelated page cannot.

## Billing and pagination

Each fresh page costs one customer credit, down from two. Cache hits, duplicate requests sharing an active lookup and failures cost zero. Omit `cache_max_age` for current audience counts. The first page alone supports opt-in caching for `1d`, `3d`, `7d`, `14d` or `30d`. A cached response can show a stream that has since ended.

Pass the entire URL-encoded token as `continuationToken` or `cursor` with the same channel identifier. Stop at null. If the token expires or the feed shifts across a page boundary, omit the token and cache option to start over. Live, video and playlist tokens are separate. Use the same private `YOUTUBE_CURSOR_SECRET` across restarts and instances. Without it, the signing key lasts for one process.

## Operations

The scraper reads the public `/streams` tab and its continuation via Decodo, then Rayobyte, using the [channel proxy settings](youtube-channel.md). Each public attempt has a 12-second deadline and a 4 MiB cap. The [ScrapeCreators channel lives API](https://scrapecreators.com/youtube/endpoints/channel-lives) is the last fallback. It uses `SCRAPE_CREATORS_API_KEY` with a 15-second deadline. The verified fresh request cost one provider credit.

Public continuations stay on the public proxies. Managed continuations and legacy raw tokens require the managed provider. A full shared queue returns HTTP 503 with a five-second retry delay. Discord warnings identify this route and the failing stage.

The daily offline runner discovers `src/services/youtube-channel-lives.test.js`. Run `npm run test:morning -- --dry-run` to check all scripts without sending Discord notifications.
