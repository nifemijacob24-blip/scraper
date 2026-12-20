# YouTube video comments

Use the existing API key header or Bearer token with `GET /v1/youtube/video/comments`.

```http
GET /v1/youtube/video/comments?url=https%3A%2F%2Fyoutu.be%2Farj7oStGLkU
GET /v1/youtube/video/comments?url=https%3A%2F%2Fwww.youtube.com%2Fshorts%2FhfmjQUMNF7g&order=newest&cache_max_age=1d
```

| Parameter | Meaning |
| --- | --- |
| url | Required YouTube watch, youtu.be, Short, live or embed URL |
| order | top (default) or newest. YouTube can keep a pinned comment first in either order |
| continuationToken | URL-encoded token from the previous response. The cursor alias is also accepted |
| cache_max_age | 1d, 3d, 7d, 14d or 30d. Omit for a fresh lookup |

The response includes `success`, `comments`, `continuationToken`, `credits_remaining` and `credits_charged`. Each top-level comment includes its ID, content, publication label, publication timestamp when available, reply level, author, engagement counts and an optional `repliesContinuationToken`. This endpoint does not fetch replies. Use only the top-level continuation token to advance the page.

The public reader preserves user text and relative publication labels. When only a relative time is available, `publishedTime` is null. Abbreviated counts are approximate. Missing counts and flags are null. A valid comment may have an explicitly empty string. Missing text fields and entirely unreadable pages fail validation. Confirmed empty results return an empty list. Explicitly disabled comments return HTTP 403. An unavailable video returns HTTP 404.

## Pagination and cost

Repeat the video URL and order on each page. A null continuation ends the feed. Signed tokens bind the video, URL mode, order and source and carry the previous page IDs. Set `YOUTUBE_CURSOR_SECRET` consistently on Azure instances to preserve pagination across restarts. If a token expires or the page boundary repeats, restart without the token. Legacy managed tokens still go to the managed provider. Public continuations use only the public proxies.

Each successful fresh page costs one customer credit. Shared duplicates, cache hits and failures cost zero. Only the first page can use opt-in caching. The shared B1 queue returns HTTP 503 with a five-second retry interval on overload.

Each public attempt has a 12-second deadline shared between the watch page, comment list and optional order change. Responses are limited to 4 MiB per request. Decodo runs first, then Rayobyte. The final [ScrapeCreators fallback](https://docs.scrapecreators.com/v1/youtube/video/comments/) uses `SCRAPE_CREATORS_API_KEY`, a 35-second deadline and one provider credit per request. Its published limits are approximately 1,000 top comments or 7,000 newest comments. Provider authorization failures are separate from disabled comments.

## Verification

The morning suite discovers `src/services/youtube-video-comments.test.js`. Use `node scripts/time-youtube-channel.js comments https://youtu.be/arj7oStGLkU newest 2` for independent two-page proxy checks with metered traffic. Managed calls, billing writes and notifications are disabled in the timing script.
