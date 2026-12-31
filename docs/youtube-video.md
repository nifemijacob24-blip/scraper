# YouTube video and Short details

Call `GET /v1/youtube/video` with the existing API key or Bearer header. This endpoint returns metadata only.

```http
GET /v1/youtube/video?url=https%3A%2F%2Fyoutu.be%2FjNQXAC9IVRw
GET /v1/youtube/video?url=https%3A%2F%2Fwww.youtube.com%2Fshorts%2FhfmjQUMNF7g&language=en&cache_max_age=1d
```

- `url` is required. Use a YouTube watch, Shorts, live, embed or youtu.be link with an 11-character ID. URL-encode the value. The service sends requests only to the canonical watch host and discards sharing parameters.
- `language` is an optional two-letter preference such as `en`, `es` or `fr`. The default is English. YouTube can ignore the preference.
- `cache_max_age` accepts `1d`, `3d`, `7d`, `14d` and `30d`. Omit it for a fresh request. Video ID, language and Short URL mode separate cache entries. There is no pagination.

## Fields and limits

The top level includes success, customer credits, cache information, video ID, URL, title, description, thumbnail, video type, channel details, counts, duration, genre, keywords and publication information. Count labels can be abbreviated. Numbers derived from those labels are approximate. Unavailable counts and timestamps are null.

Recommendations, chapters and caption metadata depend on the public response. Caption playback URLs, storyboard signatures, tracking parameters and raw player data are excluded. The response keeps `storyboardSpec` and `most_replayed` null and `descriptionCards` empty. Public pages may omit collaborators, AI disclosures and paid promotion information. No audio or video is downloaded. The transcript route is independent.

## Operations

One fresh result costs one customer credit. Cache hits, simultaneous duplicates, failures and overload are free. The route shares the B1 lookup queue and result cache. On queue saturation retry after five seconds.

The public reader uses [the US proxy configuration](youtube-channel-community-posts.md), first Rayobyte and then Decodo. Each public request has a 9.5-second timeout and a 4 MiB response limit. It checks the requested ID against player and watch metadata, verifies public playability and rejects login and challenge responses. Explicitly unavailable videos stop retries and return HTTP 404 with zero credits. Both proxies can encounter login prompts, particularly for Shorts.

The final [ScrapeCreators video fallback](https://docs.scrapecreators.com/v1/youtube/video/) uses `SCRAPE_CREATORS_API_KEY` and a 9.5-second deadline. Its published fresh cost is one provider credit. The service forwards the validated language and opt-in cache preference. Upstream authorization failures never become customer balance errors.

The morning suite discovers `src/services/youtube-video.test.js`. For a live, metered comparison, run `node scripts/time-youtube-channel.js video https://youtu.be/jNQXAC9IVRw en`. It isolates each proxy with managed fallback disabled and simulated billing. Timings include the public request, extraction and validation. They exclude real authentication and database latency.
