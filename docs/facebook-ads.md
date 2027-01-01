# Facebook Ad Library

Use the existing API key and the following paths. A successful fresh result normally costs one customer credit per page. Confirmed empty company ads pages, cache hits, simultaneous requests sharing the same lookup, failures and an explicit unavailable transcript cost zero. Responses include `credits_charged` and successful responses include the customer's `credits_remaining`.

| Method | Example | Retrieval |
| --- | --- | --- |
| GET or POST | `/v1/facebook/adLibrary/search/ads?query=Nike&country=US` | Public first page, managed continuation |
| GET | `/v1/facebook/adLibrary/ad?id=1538635204748433` | Public details matched by archive ID |
| GET | `/v1/facebook/adLibrary/ad/transcript?id=1538635204748433` | Managed transcript |
| GET or POST | `/v1/facebook/adLibrary/company/ads?pageId=15087023444&country=US` | Public first page by page ID, managed continuation or company name lookup |

## Inputs and output

When a company has no matching ads, retrieval stops immediately without trying another provider. The endpoint returns HTTP 200 with `success: true`, `ads: []`, `has_more: false`, `cursor: null`, `credits_charged: 0` and the customer's unchanged balance. A blocked or incomplete page still triggers normal failure handling.

For page ID lookups, an empty first page describes the public rows returned for that view. Facebook can report a positive count even when it returns no rows, with or without a next page. In that case the endpoint ends the feed only when the matched response reports normal service, no hidden or blank ads, and a non-deleted page. Pagination must explicitly indicate whether another page exists and supply a valid cursor if it does. This does not establish that the advertiser has no ads elsewhere or that subsequent pages would be empty.

- Both single-ad routes accept `id` or a full Ad Library URL in `url`. For example, use `url=https%3A%2F%2Fwww.facebook.com%2Fads%2Flibrary%2F%3Fid%3D1538635204748433`. If both parameters are supplied, they must identify the same ad. Send large IDs as strings.
- Details include the advertiser, creative, duration, platforms and available audience reach. Public pages can omit reach or targeting. Missing reach stays null. An ad's destination page, headline or body text cannot establish what was spoken in the video.
- Transcript responses contain `ad_id`, `url`, `transcript_available` and `transcript`. [GetAnyAPI](getanyapi.md) handles ad transcripts. Unavailable transcripts cost zero credits.
- Only details and transcripts support `cache_max_age`. Omit it for fresh retrieval or choose `1d`, `3d`, `7d`, `14d` or `30d`. Each route uses its own bounded cache. Provider hits do not reset the age. Search results are never stored.
- For [keyword search](https://docs.scrapecreators.com/v1/facebook/adlibrary/search/ads/), supply `query`. Optional `search_type` values are `keyword_unordered` and `keyword_exact_phrase`. Use `ad_type=all` or `political_and_issue_ads`. For [company ads](https://docs.scrapecreators.com/v1/facebook/adlibrary/company/ads/), prefer `pageId` to identify the exact advertiser. A `companyName` alone requires managed name resolution.
- Both lists support `country` (two letters or `ALL`), `language` (two letters), `status` (ACTIVE, INACTIVE or ALL), `media_type` (ALL, VIDEO, IMAGE, MEME, IMAGE_AND_MEME or NONE), `sort_by` (total_impressions or relevancy_monthly_grouped), `start_date` and `end_date` (YYYY-MM-DD). Details and both lists accept boolean `trim`.
- Both lists return `ads`, `has_more` and `cursor`. Keyword search includes `total_results`. Keep the original filters and pass the opaque cursor unchanged in a JSON POST body, or URL-encode it once for GET. POST fields take precedence over query parameters. Omit the cursor to restart.

## Operations

Company ads first pages by page ID use Decodo, then Rayobyte, then ScrapeCreators. Keyword search and ad details keep Rayobyte first, then Decodo, then ScrapeCreators. Public lookups use Playwright Chromium. Ensure the Chromium installed by the project's postinstall command and its Linux libraries are available on the host. Browser requests block media, images, fonts and stylesheets. The parser uses structured data from the requested public document. It checks search filters, advertiser IDs, ad identity and page boundaries. Unverified empty results, missing data and incomplete pages advance to the next provider.

Company ads, keyword search and ad details take a browser slot only if one is immediately available. When all browser slots are occupied, the request goes directly to ScrapeCreators within its existing shared lookup slot. This can increase provider costs during bursts. Duplicate requests still share the lookup and customer pricing is unchanged. Browser contention does not count against proxy health.

The shared lookup queue still defaults to 16 active requests, 16 waiting and 10 seconds maximum wait. If that queue fills or expires, or the browser is busy and ScrapeCreators is unconfigured or cooling down, the API returns HTTP 503 with a five-second retry interval and no charge. Each provider attempt has a 10-second limit through validation. Failures issue grouped alerts without query text, cursors, proxy URLs or provider credentials.

## Local verification

Company ads proxy warnings describe a single attempt. The elapsed time excludes queue wait. A 502 warning can indicate a browser, network or validation problem. Check the request log for the final HTTP status and charge. Discord groups repeated alerts for each stage for 60 seconds, so alerts alone cannot identify the outcome of an individual request.

Direct HTTP returned 403 through both gateways. A normal browser navigation could load a subsequent public document. The table reports local browser retrieval through extraction and validation, one sample per successful cell, in seconds. No region override or cache was used. Search rows used the first page, active ads and US country. These are individual attempts, not deployed throughput estimates.

| Request | Rayobyte | Decodo | Outcome |
| --- | ---: | ---: | --- |
| Ad 1538635204748433 | 7.27 | 5.64 | Exact archive ID and video. Decodo succeeded after a simulated primary failure. A separate Decodo attempt timed out at 9.49 seconds. |
| Keyword Nike | 7.09 | 4.97 | 30 ads per gateway |
| Company 15087023444 | 6.75 | 4.77 | 30 ads per gateway |
| Transcript for the same ad | No caption track | No caption track | Examined during the details checks. No separate proxy transcription timing. |

A separate all-country Nike search timed out on Rayobyte and returned 29 ads via Decodo in 14.8 seconds combined. Public cursor URLs repeated all 30 first-page ads. A managed POST using each public cursor returned 10 additional ads with zero first-page ID overlap in each test. One previous keyword continuation timed out. Managed-only pagination also returned 30 then 10 ads per list with zero overlap. The transcript check returned speech for the test video.

Managed verification reported 12 provider credits in total. Two additional requests timed out without confirmed billing. A different transcript example returned 404 and cost zero. Offline tests mock notifications, billing and upstream requests. No external test alerts were sent.
