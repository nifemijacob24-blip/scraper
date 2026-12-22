# TikTok video transcript

Send an authenticated GET /v1/tiktok/video/transcript?url=https%3A%2F%2Fwww.tiktok.com%2F%40stoolpresidente%2Fvideo%2F7499229683859426602&language=en. The response preserves success, credits_remaining, credits_charged, id, url and transcript. Native captions are WebVTT. IDs are strings.

Supply a TikTok video URL. Optionally provide a two-letter language and use_ai_as_fallback=true. The default selects the first native WebVTT track and leaves AI disabled. A specified language selects a matching track. This endpoint does not support cache_max_age or pagination. A successful fresh transcript costs one customer credit, including the optional AI fallback. Failed requests, concurrent duplicates and provider cache hits are free.

## Retrieval and cost

Full links go through Decodo then Rayobyte. Each attempt downloads the video page and one matching caption file via Axios. Both requests share a 9.6 second deadline. No browser, audio or video download is required. The service checks the video ID, restricts caption hosts, disables redirects and validates the caption format.

Short links and unresolved native captions use [ScrapeCreators](https://docs.scrapecreators.com/v1/tiktok/video/transcript/) with a 10-second timeout. Default provider pricing is one credit for native captions or eligible opt-in AI transcription up to two minutes. Long paid transcription is not enabled. A missing transcript is not a billable success. Sequential attempts and queue wait can exceed 10 seconds in total.

## Verification

Run node --test src/services/tiktok-transcript.test.js offline. The public example above returned 45 English cues and 3,045 transcript bytes. One measured HTTP attempt per proxy with no language filter produced the following local observations. Each repeat used language=en through the integrated service with the other providers disabled.

| Proxy | Initial time | Combined encoded response bodies | Integrated repeat |
| --- | ---: | ---: | ---: |
| Decodo | 3.792 s | 93,057 bytes | 3.856 s |
| Rayobyte | 6.402 s | 99,081 bytes | 7.205 s |

Body sizes exclude request headers, response headers and connection overhead. They do not measure exact billed proxy traffic. These measurements are per successful attempt and exclude exploratory requests. Managed fallback, AI, database calls and Discord alerts were mocked.
