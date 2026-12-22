# TikTok video details

Send an authenticated GET /v1/tiktok/video?url=https%3A%2F%2Fwww.tiktok.com%2F%40stoolpresidente%2Fvideo%2F7499229683859426602. The response includes success, credits_remaining, credits_charged, aweme_detail, transcript, cached and cached_at. Status fields are included when available. There is no pagination.

| Option | Behavior |
| --- | --- |
| url | Required TikTok video, photo post or short link |
| get_transcript | Set true for native captions when available. No AI transcription. Default false |
| region | Optional two-letter country code. Uses the managed service |
| trim | Set true for fewer fields. Default false |
| download_media | Set true to request permanent media links in download_media_urls. Default false |
| cache_max_age | Opt in with 1d, 3d, 7d, 14d or 30d. Omit for a fresh lookup |

Fresh details cost 1 customer credit. A successful download request costs 11 credits total regardless of file count. Missing download links fail without billing. Cache hits, concurrent duplicates sharing work and failures cost zero. Local results and managed requests respect opt-in cache age. Temporary playback and image URLs can expire before a cached response does. Omit cache_max_age to refresh them.

## Retrieval

Full video links with default region use Axios through Decodo and then Rayobyte. The scraper reads embedded video data and requests only the selected WebVTT file when captions are requested and available. No browser, video or audio transfer is needed. IDs remain strings. Public duration is supplied in whole seconds and converted to milliseconds. The public response supplies core post, creator, statistics, music, playback and cover fields. Additional provider-specific metadata and watermark-free links are not guaranteed.

[ScrapeCreators v2](https://docs.scrapecreators.com/v2/tiktok/video/) handles failures, short links, photo posts, region selection and permanent downloads. Standard requests normally cost one provider credit. Downloads with assets can cost ten provider credits. Each attempt is capped at ten seconds. A chain of attempts can take longer.

## Local verification

Run node --test src/services/tiktok-video.test.js for offline tests. One HTTP check per proxy on the example above returned matching creator, ID and video metadata. Encoded response body sizes exclude network overhead. One integrated repeat per proxy with get_transcript=true returned 45 caption cues.

| Proxy | Details only | Body bytes | With transcript |
| --- | ---: | ---: | ---: |
| Decodo | 2.551 s | 89,839 | 3.513 s |
| Rayobyte | 3.214 s | 96,091 | 5.715 s |

Two managed response checks with and without trim reported one provider credit each. A separate US-region request timed out and its provider cost is unknown. Permanent downloads and notifications were simulated.
