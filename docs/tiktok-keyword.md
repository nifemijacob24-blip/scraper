# TikTok keyword search

Send an authenticated GET /v1/tiktok/search/keyword?query=coffee. The response contains success, credits_remaining, credits_charged, cursor, has_more and videos. Each video retains id, desc, create_time, url, author, stats and video_data. IDs are strings. Missing numeric values are null.

| Option | Values |
| --- | --- |
| query | Required nonempty text |
| date_posted | all-time (default), yesterday, this-week, this-month, last-3-months, last-6-months |
| sort_by | relevance (default), most-liked, date-posted |
| region | Optional two-letter country code for retrieval |
| trim | true or false (default), forwarded for managed results |
| cursor | Omit initially. Return the previous cursor unchanged with the same filters until has_more is false. |
| cache_max_age | Optional 1d, 3d, 7d, 14d or 30d on page one |

[ScrapeCreators keyword search](https://docs.scrapecreators.com/v1/tiktok/search/keyword/) is the only source for every page. It uses SCRAPE_CREATORS_API_KEY and costs one provider credit per call. Both public proxies failed verification. Three consecutive temporary failures pause calls for five minutes. Duplicate video IDs within a page are removed. Rankings can change and videos can recur across pages.

Charge one customer credit per fresh successful page. Cache hits, shared duplicates and failures are free. Cache is local and opt-in. Cursor pages bypass reads and writes. No post history is retained.

Run node --test src/services/tiktok-keyword.test.js for offline coverage. In a local first-page check for coffee with defaults, one validated attempt per proxy failed to yield usable data. Decodo took 3.669 seconds and Rayobyte took 2.963 seconds. One live ScrapeCreators request returned 30 validated videos and a numeric cursor in 12.969 seconds for one provider credit. Alerts were simulated.
