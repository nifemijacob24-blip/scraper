# YouTube channel community posts

Use `GET /v1/youtube/channel/community-posts` with the existing API key or Bearer authentication. Supply a handle with or without @, or a 24-character channel ID. The ID takes precedence.

```http
GET /v1/youtube/channel/community-posts?handle=NASA
GET /v1/youtube/channel/community-posts?channelId=UCLA_DiR1FfKNvjuUpBHmylQ&cache_max_age=1d
```

Success returns `success`, `credits_remaining`, `credits_charged`, `posts` and `continuationToken`. Each post contains `id`, `url`, `channel`, `content`, `image`, `images`, `likeCountText`, `likeCount`, `publishedTimeText`, `publishedTime` and `video`. The first image is also available as `image`. Attached video fields include the video ID, title, URL, thumbnail, views, publication label and duration where available.

Relative time labels do not establish exact timestamps. Missing counts and absolute times are null. Abbreviated counts are approximate. The endpoint preserves poll question text when supplied as post content. Poll choices, results and comments are outside the response schema. An explicit empty feed returns an empty list. Incomplete results are retried through the next eligible provider.

## Billing and pagination

A fresh page costs one customer credit. Shared duplicates, cache hits and failures cost zero. Omit `cache_max_age` to fetch fresh data. The first page alone supports optional caching for `1d`, `3d`, `7d`, `14d` or `30d`.

Pass the entire URL-encoded token as `continuationToken` or `cursor` with the same identifier. Stop at null. On an expired token or repeated page boundary, restart without a cursor or cache option. Reuse the private `YOUTUBE_CURSOR_SECRET` across instances and restarts. Without it, the signing key lasts only for the current process.

## Operations

Public requests read YouTube's Posts tab at `/posts` and follow its own continuation commands. Each proxy has a 12-second deadline and a 4 MiB response limit. No image or video files are downloaded.

1. Decodo uses `PROXY_URL`. On gate.decodo.com with a plain residential login and port 10001–49999, only this endpoint selects the [US backconnect configuration](https://decodo.com/faq/getting-started/what-are-backconnect-proxies) on port 7000. Explicit country and session settings are preserved.
2. Rayobyte uses the [channel proxy settings](youtube-channel.md). Login and consent pages cannot supply posts.
3. The [ScrapeCreators community posts API](https://docs.scrapecreators.com/v1/youtube/channel/community-posts/) uses `SCRAPE_CREATORS_API_KEY` as the last fallback. A fresh managed call costs one provider credit. Its timeout is 15 seconds.

Public continuation pages stay on the public proxies. Managed continuations and legacy raw tokens require the managed provider. Queue overload returns 503 with a five-second retry delay. Discord warnings are grouped by endpoint and stage.

The morning runner discovers `src/services/youtube-channel-community-posts.test.js`. Run `npm run test:morning -- --dry-run` without sending Discord alerts.
