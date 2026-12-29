# Zillow search and property details

Both routes use the existing API key middleware. A fresh successful request costs one customer credit. A provider replay or cache hit, an identical request sharing active work, a rejected request or a failure costs zero. Both endpoints reject `cache_max_age` and never store results locally. Responses include `success` and `credits_charged`. Successful responses also include the customer's `credits_remaining`.

## Search

`GET /v1/zillow/search?location=Austin%2C%20TX&page=1`

Use a city, ZIP code, county or neighborhood as `location`. The result includes `query`, `total_results_on_page` and `listings`. Each listing includes its property ID (`zpid`) and Zillow URL. Available fields can include the address, price, currency, bedrooms, bathrooms, living area, type, status, coordinates and images.

[GetAnyAPI Zillow Search](https://getanyapi.com/api/zillow/search) documents a maximum of 25 results and no page or offset input. Omit `page` or use `page=1`. Other values return HTTP 400 before provider work. Previously, the API echoed later page numbers while requesting the same first batch. Use a narrower location for a more specific search.

## Item

`GET /v1/zillow/item?zpid=83126034`

Alternatively pass a URL-encoded Zillow home details link in `url`. If both are supplied the numeric IDs must match. Queries and fragments are removed before calling [GetAnyAPI Zillow Property](https://getanyapi.com/api/zillow/property). A ZPID alone uses the existing `/homedetails/property/{zpid}_zpid/` URL format. The service checks both the returned ID and the listing URL before charging.

The property fields appear at the top level, including `zpid`, `url`, address information, and available details such as price, home status, description and images. Missing numeric values are never filled with zero. A confirmed missing property or empty search returns HTTP 404. Malformed results, conflicting IDs and duplicate search listings fail validation.

## Service and verification

Set `GETANYAPI_KEY` in the server environment. Both routes retain their original GetAnyAPI operations. Provider charges are separate from customer credits. Each call has a 9.8-second HTTP deadline and a 10-second limit through validation. The shared queue returns HTTP 503 and `Retry-After: 5` on overload. Three consecutive provider failures pause that route for five minutes. Alerts group by route and stage. Logs contain the location length or the property ID, without raw search text or full listing URLs.

Direct public attempts returned HTTP 403 on both proxies. Browser checks also stopped at access-denied pages. Production skips those paths. Each entry below is one local attempt in seconds through rejection, with paid fallback disabled.

| Fixture | Rayobyte HTTP | Decodo HTTP | Rayobyte Chromium | Decodo Chromium |
| --- | ---: | ---: | ---: | ---: |
| Austin, TX, page 1, city URL | 0.323 | 0.432 | 4.878 | 2.988 |
| Austin, TX, page 1, location URL | 1.415 | 1.859 | Skipped | Skipped |
| Property 83126034, full home details URL | 3.412 | 1.927 | 2.991 | 2.812 |

There was no public first page to use for a second-page check. GetAnyAPI credentials were absent locally. Live provider latency and responses, including ZPID-only resolution, remain unverified. Tests use simulated provider, billing and notification calls. No paid calls or external alerts were sent.

Run `node --test src/services/zillow-search.test.js src/services/zillow-item.test.js` for focused coverage.
