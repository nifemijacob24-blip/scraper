# YouTube transcripts

Use the existing API key or Bearer header with `GET /v1/youtube/transcript`.

```http
GET /v1/youtube/transcript?url=https%3A%2F%2Fyoutu.be%2FbjVIDXPP7Uk
GET /v1/youtube/transcript?url=https%3A%2F%2Fwww.youtube.com%2Fshorts%2FhfmjQUMNF7g&language=en-US&cache_max_age=1d
```

Supply a YouTube watch, live, embed, Short or youtu.be URL. Omit `language` for automatic selection (the first listed public track or the default public transcript). A language such as `en` prefers an exact match and can select a regional variant. A regional code such as `en-US` requires that specific variant. Manual captions take precedence over automatic captions among equal matches. This endpoint retrieves existing captions without downloading audio or translating text.

Success returns `videoId`, `type`, `url`, `language`, `transcript`, `transcript_only_text`, cache status and customer credit fields. `captionTracks` lists safe language metadata when available and is empty for panel-only results. Signed caption URLs are excluded. Each segment has `text`, millisecond strings `startMs` and `endMs`, and `startTimeText`. There is no pagination.

A fresh transcript costs one credit. Cache hits, shared duplicates and failures cost zero. Omit `cache_max_age` for fresh results. Supported ages are 1d, 3d, 7d, 14d and 30d. Local entries over 128 KiB are skipped. Language and Short requests have separate cache keys.

## Public extraction and fallback

Decodo runs first, then Rayobyte. Each has one 12-second deadline covering the watch page (4 MiB maximum), any playable caption request and the public transcript panel (2 MiB maximum per caption response). The reader uses HTTP and the shared lookup queue. No browser, cookies, media or extra Azure setting is required.

When playable tracks are unavailable or timed text fails, the reader can use the description's [Show transcript control](https://support.google.com/youtube/answer/15930243) if publicly offered. It checks the requested video, button, panel, chapter order, row IDs and timestamps. Silent chapters are skipped only when their timing data contains a heading alone. The panel groups captions into longer rows. Exact segment counts and punctuation can differ by source.

The panel may have no language label. The reader identifies English, French, German, Spanish, Portuguese or Italian from common words in the first 100 rows (up to 12,000 characters). This is a heuristic and can misclassify mixed-language speech. A match needs six distinct words and a lead of four over the runner-up. Uncertain, mismatched and region-specific selections require another source. Some Shorts omit the public control entirely. Private content, page-level challenges and incomplete results are never returned.

 The [managed transcript fallback](https://docs.scrapecreators.com/v1/youtube/video/transcript/) uses `SCRAPE_CREATORS_API_KEY`, a 35-second deadline and one provider credit per fresh transcript. Confirmed unavailable captions return 404. Local overload returns 503 with Retry-After set to 5 seconds.

The morning runner includes `src/services/youtube-transcript.test.js`. To time both proxies independently with managed calls, billing and alerts disabled, run `node scripts/time-youtube-channel.js transcript https://youtu.be/bjVIDXPP7Uk en`. This consumes metered proxy traffic.
