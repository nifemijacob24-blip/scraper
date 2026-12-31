# Google Search

Send an authenticated `GET /v1/google/search?query=Node.js%20documentation&region=US&page=1`. A successful response includes `success`, `credits_remaining`, `credits_charged` and `results`. Each result contains `url`, `title` and `description`. A missing snippet is an empty string.

| Parameter | Accepted values |
| --- | --- |
| `query` | Required nonempty search text |
| `region` | Optional two-letter country code. |
| `date_posted` | Optional `last-hour`, `last-day`, `last-week`, `last-month` or `last-year` |
| `page` | Integer 1 through 11, default 1 |
| `cache_max_age` | Optional `1d`, `3d`, `7d`, `14d` or `30d` |

Each fresh successful page costs one customer credit. A cache hit, a concurrent duplicate sharing the same lookup or a failed request costs zero. Without an age, the service skips local cache reads and writes. The local cache separates queries, regions, dates and page numbers. Search uses numbered pages. Keep the other options unchanged when incrementing `page`. Rankings can change between requests.

## Retrieval and costs

ScrapeCreators handles Google Search first. Each distinct miss makes at most one provider request. After three consecutive temporary failures the affected provider pauses for five minutes. While ScrapeCreators is paused or its key is missing, new searches use [GetAnyAPI](getanyapi.md) when configured. Only ScrapeCreators supports `last-month`. The next request after the pause tries ScrapeCreators again. Both paths share the same opt-in cache, in-flight requests and customer billing.

## Verification

Run `node --test src/services/google-search.test.js` for offline coverage with mocked provider, billing and notifications. Decodo and Rayobyte timings do not apply because this endpoint uses neither proxy.
