# Building and rebuilding API endpoints

These rules apply to every platform in this repository. Serve reliable public data, control provider costs and keep the existing API compatible. Follow the user's latest explicit instructions when product rules change. Keep platform-specific settings, exceptions and examples in the relevant platform documentation.

## Before changing an endpoint

1. Start in [server.js](server.js). Follow mounted routers into their platform folders. Trace authentication, [cache middleware](cacheMiddleware.js), extraction, billing, logging and alerts. Check the platform's documentation and tests.
2. Record the method, path, aliases, defaults, input formats, status codes, pagination and response shape. Identify which fields the public source actually supplies, which options require a managed service and how each option is priced.
3. Reuse shared patterns. Verify the target platform's hosts, identifiers, proxy settings, cursor format, provider support and limits independently. Never copy another route's pricing exceptions, port overrides, alert paths or pagination dependencies by default.
4. Work on the requested endpoint. Preserve unrelated routes, user edits and local configuration. Legacy routes may still follow older product rules.

## Implementation pattern

- Use Node.js, CommonJS, Express and the existing dependencies. Follow the platform's existing module layout. Keep request validation and HTTP responses in the route, extraction and normalization in scraper modules, and provider selection, queues, caching and billing in services.
- Validate handles, IDs, URLs, cursors and options before external calls. Build requests against known platform hosts. Keep large IDs as strings. Preserve supported options such as `trim` and region.
- Prefer a lightweight HTTP request through Axios and the configured proxy. Read structured JSON from public responses, including data embedded in the initial document. If rendering is necessary, use the bounded Playwright path and inspect public JSON responses. Avoid unnecessary media downloads. Close browser resources and clear timers on every exit.
- Respect login, challenge and private-content boundaries. Never treat an error page, a mismatched account or an incomplete result as success just because HTTP returned 200. Validate identity, required fields and pagination. Distinguish a genuine empty feed from a failed extraction. Never invent unavailable fields or report missing counts as zero.

## Provider order and cost control

| Order | Role | Configuration |
| --- | --- | --- |
| 1 | Our scraper through Decodo | `PROXY_URL` |
| 2 | Our scraper through Rayobyte | `RAYOBYTE_PROXY_URL` |
| 3 | The endpoint's existing managed fallback | ScrapeCreators uses `SCRAPE_CREATORS_API_KEY` |

- Use the managed provider appropriate for the platform. Skip absent or duplicate backup configurations. Rayobyte takes precedence over legacy `OXYLABS_PROXY_URL`. Only one backup proxy should run. Stop on the first validated result.
- Keep proxy selection local to the request. Never overwrite the shared proxy URL to change one platform. Start each attempt with clean parser state. Use bounded timeouts and independent cooldowns per provider and lookup mode. The current policy pauses a provider for five minutes after three consecutive failures and resets its failure count on success.
- Budget for the single Azure B1 instance. Share bounded queues and account for combined load across routes. Limit active requests, waiting requests, wait time, browsers and media processing. Cap download sizes and durations. Measure throughput under realistic load before quoting requests per minute.
- Use a managed service directly only when an option requires a capability the public source cannot supply. Document that dependency and its cost. Avoid repeated paid work after an invalid input, confirmed unavailable resource or failed debit.
- Local saturation must return HTTP 503 with `Retry-After: 5` and zero credits charged. Never send overflow to a paid provider or count queue pressure as proxy failure.

## Customer billing and caching

| Outcome | Customer credits |
| --- | ---: |
| Successful fresh result, including each newly fetched page | 1 base credit |
| Fresh result with an explicitly priced option | Base price plus the documented surcharge |
| Local or provider cache hit | 0 |
| Duplicate sharing the same in-flight lookup | 0 additional |
| Failure, invalid input, overload or timeout | 0 |

- Authenticate once. The global `/v1` middleware already runs before the routes. Keep the balance check. For a new lookup, check the full price before starting paid work. Return HTTP 403 with the required credit amount if the balance is insufficient.
- Calculate prices from validated options. For an endpoint with the approved `download_media=true` surcharge, charge 1 + 10 = 11 credits once per fresh request, regardless of the number of files. Omitted or false adds nothing. Apply this surcharge only where the product rules specify it. Provider fees and retries never set the customer price.
- Use a conditional database update that checks the current balance and handles concurrent debits. Charge the full amount once after validating the result and before publishing success or a cache entry. Never add a second debit via `req.user.credits -= ...`. Detect balance thresholds crossed by a multi-credit debit, including when the new balance falls below the threshold.
- Return the customer's `credits_remaining` and `credits_charged`. Never forward a provider balance. Log the actual endpoint, safe parameters, cost and status once. Check the middleware's finish listener to avoid duplicate ledger entries.
- **Fresh by default.** Without `cache_max_age`, skip result cache reads and writes and omit that parameter from provider calls. Identical simultaneous requests may share a live lookup. Keep different freshness policies separate.
- Allow opt-in caching with `1d`, `3d`, `7d`, `14d` or `30d`. Reject invalid values. Bound cache size and include every result-changing option in the key. Enforce the requested age on reads. Never reset the age of a provider cache hit or store failures, credentials or billing metadata.
- Use one cache layer per endpoint. Exclude service-managed routes from the universal cache and keep responses containing balances private with `Cache-Control: private, no-store`.
- **Do not cache cursor pages or persist post history.** Only the first page of a cursor-based feed is eligible for opt-in caching. Preserve cursor aliases and treat provider cursors as opaque. Test page boundaries for repeated or skipped items. Document any provider dependency and its cost.

## Customer-facing responses

- Return failures through `res.status(...).json(...)` with `success: false`, a useful `error` and `credits_charged: 0`. Use the shared [public error middleware](src/utils/public-api-errors.js) for all `/v1` routes. Register new static guidance there and test the final HTTP response.
- Never expose vendor names, upstream URLs, credentials, raw exceptions, stack traces, debug objects or provider account details in customer errors. Return only contracted fields on success. Preserve legitimate user-generated content.
- Explain what the customer can do next. Name missing parameters, list valid choices, explain how to restart expired pagination and give retry guidance for temporary failures. Keep upstream authentication and quota failures separate from customer API key and balance errors.

| Condition | Expected response |
| --- | --- |
| Invalid input | 400 with the parameter and accepted format |
| Insufficient customer balance | 403 with the required credits |
| Missing or unavailable content | 404 without guessing why it is unavailable |
| Rate limit | 429 with retry guidance |
| Local queue full | 503 with `Retry-After: 5` and a matching message |
| Timeout | 504 with a suggestion to retry |

## Discord and secrets

- Use [src/utils/notifier.js](src/utils/notifier.js) and `DISCORD_WEBHOOK_URL`. Alert on provider failures even when fallback succeeds, queue overload and final extraction failure. Group repeats by endpoint and stage for 60 seconds. Keep the final outage alert independent of provider warnings.
- Pass the actual method, route, platform, stage and sanitized status to internal monitoring. Check for hardcoded endpoint names before reusing any notifier. Notification failures must not break API responses.
- Keep secrets in local `.env` and Azure App Service settings. Never print, commit or send keys, passwords, webhook URLs, proxy credentials, full request objects or unsanitized upstream errors. Use simulated Discord and database calls for tests.

## Verification and handoff

1. Add offline `node:test` coverage for success, invalid or partial results, proxy order, fallback, cooldowns, overload, billing, concurrency, cache opt-in and isolation, pagination and sanitized alerts. Mock paid services. Test priced options enabled, disabled and omitted, low balances, failed debits, free hits and shared duplicates. Inject simulated vendor errors and confirm no internal details reach customers.
2. Run `node --check server.js`, `npm test` and `git diff --check`. Review new files and `git status --short` for accidental secrets or generated artifacts.
3. When live verification is in scope, test the primary with the paid fallback disabled, then simulate primary failure and verify the backup independently. Check actual fields and IDs. Keep paid calls limited and report their cost. Test Discord delivery separately from mocked alerts.
4. Report what changed, how to call the endpoint, tests run, missing fields, fallback dependencies and remaining setup. Distinguish local tests, simulated throughput and deployed results. Do not push, deploy, purchase services or send external test alerts without authorization.
