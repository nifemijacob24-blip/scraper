# LinkedIn company

Send an authenticated `GET /v1/linkedin/company?handle=shopify`. The endpoint accepts a handle, @handle, company/handle or a LinkedIn company page URL. The `url` parameter takes precedence over `handle`. Regional company links are normalized to www.linkedin.com and tracking parameters are removed. Numeric company IDs are checked against the organization ID. The separate company posts endpoint is unchanged.

Fresh results cost one customer credit. Provider cache hits and simultaneous duplicates sharing a live request are free. A positive customer balance is required. Failures cost zero credits. This endpoint has no pagination or local cache and rejects `cache_max_age`.

## Retrieval

The route requests the public company page over HTTP through Rayobyte, then Decodo. Each attempt uses a 9.4 second HTTP deadline, a 3 MiB limit and a ten-second validation budget. It checks the canonical company link, organization ID, structured organization URL, visible company name, employee count and supporting details. The organization ID remains a string. LinkedIn's employee count can differ from the displayed company size range.

[ScrapeCreators company](https://docs.scrapecreators.com/v1/linkedin/company/) remains the final fallback with a ten-second timeout. Budget one provider credit for a fresh fallback. The full chain can take longer. Three consecutive temporary failures pause that stage for five minutes. Discord warnings are grouped by stage.

The response contains success, credits_remaining, credits_charged, id, name, slogan, description, website, logo, cover_image, industry, size, employee_count, founded, headquarters, type, location, specialties, funding, employees, posts and similar_pages. Lists reflect the public preview and can be incomplete. Public results return null for funding. Only the managed fallback can supply funding details. Optional fields never trigger another request.

Invalid input returns 400, low balance 403, unavailable content 404, throttling 429, invalid upstream data 502, overload 503 and timeout 504.

## Verification

Run `node --test src/services/linkedin-company.test.js` offline. Fresh local HTTP checks used no managed key, customer database or external notifications. Times include extraction and validation.

| Company | Decodo | Rayobyte |
| --- | --- | --- |
| Shopify, ID 784652 | 3.736 s | 3.129 s |
| Microsoft, ID 1035 | 4.600 s | Integrated retest skipped |

One integrated attempt per measured cell. Both Shopify checks returned an employee count of 30,258, six posts, four employees and ten similar pages. An earlier Microsoft page probe returned HTTP 522 on Decodo in 6.313 s and public data on Rayobyte in 5.405 s. Individual checks do not establish production throughput.
