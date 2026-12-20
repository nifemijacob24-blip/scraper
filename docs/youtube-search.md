# YouTube search

Use the existing API key header or Bearer token.

```http
GET /v1/youtube/search?query=apollo%2011
GET /v1/youtube/search?query=NASA&sortBy=popular&type=video&duration=long&uploadDate=year&region=NG&includeExtras=true
```

| Parameter | Accepted values |
| --- | --- |
| query | Required, 1 to 500 characters |
| sortBy | relevance (default), popular |
| uploadDate | today, week, month, year. Omit for any time |
| type | all (default), video, channel, playlist, shorts, live |
| duration | short (under 3 minutes), medium (3 to 20 minutes), long (over 20 minutes). Use with all or video |
| region | Two-letter country code, default US. Sent as YouTube's gl setting |
| includeExtras | true adds available description snippets and verification badges to videos and lives. Defaults to false |
| cache_max_age | 1d, 3d, 7d, 14d or 30d. Omit for fresh results |
| continuationToken or cursor | URL-encode the previous response token and repeat the query and all search options |

Results have found, videos, channels, playlists, shorts, lives, shelves and continuationToken. Shorts from public shelves appear in shorts. The compatibility shelves array stays empty. Live broadcasts appear in lives, including when returned by the video filter. Missing counts are null. Counts shown in abbreviated form can be approximate. A confirmed empty first page has found false and empty lists.

Each fresh successful page costs one customer credit. Cache hits, concurrent duplicates, failures and overload are free. Only first pages can use the result cache. Overload returns HTTP 503 with Retry-After set to 5 seconds.

The public reader uses Decodo and then Rayobyte with a 12-second deadline and 4 MiB limit per attempt. The existing [GetAnyAPI search fallback](https://getanyapi.com/api/youtube/search) uses GETANYAPI_KEY and a 35-second deadline. Its advertised price starts at USD 0.25 per 1,000 requests and varies by provider. It returns videos only and supports query, sortBy, uploadDate and its own cursors. Other types, duration, non-US region or extra metadata require the public reader. ScrapeCreators is unused.

Set YOUTUBE_CURSOR_SECRET consistently across instances and restarts. New signed cursors bind the filters, query, source and previous page IDs. Public continuations stay public. Legacy provider cursors require the managed key. Restart from page one on an invalid or expired cursor.

The morning runner discovers src/services/youtube-search.test.js. Run `node scripts/time-youtube-channel.js search "apollo 11" relevance 2` to time both proxies with managed calls, database writes and alerts disabled. This uses metered proxy traffic.
