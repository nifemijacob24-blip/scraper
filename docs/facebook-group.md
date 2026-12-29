# Facebook group details

Send an authenticated GET request with a customer API key in the `x-api-key` header.

- `/v1/facebook/group?group_id=366190054572553`
- `/v1/facebook/group?url=https%3A%2F%2Fwww.facebook.com%2Fgroups%2Fpython%2Fabout`

A numeric group_id takes priority. A Facebook group URL may use a name or numeric ID and an optional /about suffix. The service removes tracking parameters. The group posts route is separate. There is no pagination or cache_max_age option.

Each successful fresh result costs one customer credit. Provider cache hits and simultaneous duplicates sharing a lookup are free. Failures cost zero credits. The response contains success, credits_remaining, credits_charged, id, url, name, description, privacy, visibility, categories, created_at, history_summary, stats, activity, staff, rules and about_info.

Public staff and rules lists can be partial. Optional counts are null when absent. The parser requires a matching public group and exact member count. A rounded header count alone fails validation. Confirmed private or hidden groups stop with 404.

## Provider order

1. Decodo via PROXY_URL reads the public About page over HTTP.
2. Rayobyte via RAYOBYTE_PROXY_URL tries independently on temporary failure.
3. [ScrapeCreators group details](https://docs.scrapecreators.com/v1/facebook/group/) uses SCRAPE_CREATORS_API_KEY as the final fallback. Budget one provider credit per fresh managed lookup.

Proxy HTTP calls have a 9.4 second deadline and a 4 MiB size cap. Results taking over 10 seconds through validation are discarded. The fallback timeout is 9.8 seconds. Combined latency may be longer. Three consecutive temporary failures pause that provider for five minutes. Provider warnings, capacity alerts and final failures are grouped separately.

Invalid input returns 400, insufficient credit 403, unavailable groups 404, rate limits 429, unsuccessful extraction 502, local overload 503 and timeouts 504.

## Verification

Run `node --test src/services/facebook-group.test.js` offline. Local live tests used fresh requests without paid fallback, database or Discord. Each listed time covers one attempt including extraction and validation.

| Fixture | Decodo | Rayobyte |
| --- | --- | --- |
| Python Programming, group_id 366190054572553 | First lookup failed in 2.831 s. Repeat checks succeeded in 2.605 s and 2.496 s. | Success in 6.273 s |
| /groups/python, ID 270834543757117 | Success in 2.750 s | Success in 2.328 s |
| Unverified /groups/pythonprogramming | No group page in 2.431 s | No group page in 2.015 s |

The numeric fixture returned four rules and three administrator previews. The named fixture returned seven rules. These timings exclude customer HTTP and database work and do not measure deployment capacity.
