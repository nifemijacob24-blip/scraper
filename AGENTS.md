# Building and rebuilding API endpoints

These rules apply to every platform in this repository. Serve reliable public data, control provider costs and keep the existing API compatible. Follow the user's latest explicit instructions when product rules change. Keep platform-specific settings, exceptions and examples in the relevant platform documentation.

## SignalQub changelog

Document every SignalQub SaaS change in the same task, including fixes, new features, API behavior, pricing, limits, performance and documentation changes. Update the public `Changelog()` in `C:\Users\hp\OneDrive\Documents\maps\pinqub-2\src\pages\Resources.jsx` before handoff.

- Follow the existing JSX format, newest date first. Reuse the day's heading and combine related changes without duplicating entries. Mark pending releases clearly until deployment is confirmed.
- Write for customers. Explain what changed, which endpoints or features are affected, any billing impact and what customers need to do. Keep credentials, customer data, providers and private infrastructure details out of the public changelog.
- Verify the JSX and review both repositories' diffs. If the frontend is unavailable, provide the exact pending entry in the handoff and identify the blocker.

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

## Azure App Service Basic B1 resource budget

Design and benchmark for **one running Linux B1 instance** with one Node.js process. [Microsoft lists B1](https://azure.microsoft.com/en-us/pricing/details/app-service/linux/) with 1 vCPU, 1.75 GB RAM and 10 GB plan storage. The [Basic scale-out limit](https://learn.microsoft.com/en-us/azure/azure-resource-manager/management/azure-subscription-service-limits#app-service-limits) is three instances. Count additional instances only after checking the actual deployment.

| Shared resource | Default per process |
| --- | --- |
| Distinct fresh lookups | 16 active, 16 waiting, 10 seconds maximum queue wait |
| Browser work within those lookups | 1 active, up to 4 waiting |
| Video transcription within those lookups | 1 active, 2 waiting, 24 MiB per download, 120 seconds of media |
| Combined result cache | 64 MiB of serialized JSON and keys, 4,096 entries, at most 1 MiB per result |

- All new and rebuilt endpoints must reuse the [shared lookup and browser queues](src/services/instagram-basic-profile.js). Enter once per distinct miss. Never reserve an independent set of 16 workers per endpoint. Keep CPU-heavy work bounded and leave memory for Chromium, buffers, JSON parsing, the runtime and other apps on the plan.
- Use [createResultCache](src/services/result-cache.js) with an endpoint-specific entry count and byte limit. The shared budget evicts least recently used data across routes. Keep the endpoint's age checks and billing rules. An allowed cache age is a maximum, not a guarantee that an entry will remain resident.
- Keep media, debug files and request histories off persistent storage. Bound temporary files and clean them up on every exit. Keep scheduled benchmarks and the morning suite off the production request process.
- Record effective Azure settings before tuning. The shared limits use `IG_BASIC_CONCURRENCY`, `IG_BASIC_QUEUE_LIMIT`, `IG_BASIC_QUEUE_WAIT_MS` and `IG_BASIC_BROWSER_CONCURRENCY`. Existing settings override defaults. Recheck limits when adding workers or scaling out because each process has its own queue, cache and in-flight requests.
- Run `node scripts/benchmark-shared-lookups.js 150` after capacity changes. Report completed requests, rejections, p95 latency, CPU and peak RSS. This local simulation omits real database, proxy, browser and media work. Verify total instance memory, CPU, 503s, latency and provider costs under the deployed traffic mix before promising throughput.

## Provider order and cost control

- For new and rebuilt endpoints, exclude any scraping method that takes more than 10 seconds through extraction and validation. Apply a 10-second maximum timeout per provider call. Skip slow proxy paths even when they return valid data. If neither proxy meets this limit, use ScrapeCreators alone where supported.

| Order | Role | Configuration |
| --- | --- | --- |
| 1 | Our scraper through Rayobyte | `RAYOBYTE_PROXY_URL` |
| 2 | Our scraper through Decodo | `PROXY_URL` |
| 3 | ScrapeCreators for supported endpoints | `SCRAPE_CREATORS_API_KEY` |

- The user authorizes live ScrapeCreators requests whenever needed for implementation, verification and normal endpoint operation. No additional approval is needed for those calls. Keep automated tests mocked, avoid unnecessary calls and report live verification costs. This authorization applies only to ScrapeCreators.
- Follow this order for verification and production on every new or updated endpoint across all platforms. Skip unsupported providers and preserve single-proxy and managed-only modes. Leave unrelated routes unchanged.
- Stop on a validated result. If neither proxy yields usable results during verification, use ScrapeCreators alone for that endpoint or lookup mode. Skip failed proxy paths in production and document the decision. If working proxies fail during a request, fall back to ScrapeCreators alone. If unsupported, document the limitation and do not silently substitute another paid service.
- Advance on temporary failures, generic upstream blocks, timeouts and incomplete or mismatched data. Respect private content and access controls. Stop on confirmed unavailability, invalid input, local overload or a failed debit. Never retry a paid lookup to fill optional fields.
- Skip missing, duplicate or cooling-down providers. Rayobyte takes precedence over legacy `OXYLABS_PROXY_URL`. Only one backup proxy should run.
- Keep proxy selection local to the request. Never overwrite the shared proxy URL to change one platform. Start each attempt with clean parser state. Use bounded timeouts and independent cooldowns per provider and lookup mode. The current policy pauses a provider for five minutes after three consecutive failures and resets its failure count on success.
- Budget for the single Azure B1 instance. Share bounded queues and account for combined load across routes. Limit active requests, waiting requests, wait time, browsers and media processing. Cap download sizes and durations. Measure throughput under realistic load before quoting requests per minute.
- Use ScrapeCreators directly when both proxy paths fail verification or when an option requires a capability the public source cannot supply. Document that dependency and its cost. Avoid repeated paid work after an invalid input, confirmed unavailable resource or failed debit.
- Local saturation must return HTTP 503 with `Retry-After: 5` and zero credits charged. The [Facebook Ad Library exception](docs/facebook-ads.md) sends browser overflow directly to ScrapeCreators within an existing lookup slot. Never bypass the global lookup limit or count queue pressure as proxy failure.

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
- **Fresh by default.** Use a result cache only if the endpoint explicitly supports `cache_max_age` and the caller supplies a valid value. Otherwise bypass all result cache reads and writes, including universal middleware, and omit the parameter from provider calls. Never add caching to an unsupported endpoint by default. Forward the age only to providers that support it. Identical simultaneous requests may share a live lookup. Keep different freshness policies separate.
- On supported endpoints, allow opt-in caching with `1d`, `3d`, `7d`, `14d` or `30d`. Reject invalid values. Bound cache size and include every result-changing option in the key. Enforce the requested age on reads. Never reset the age of a provider cache hit or store failures, credentials or billing metadata.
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

For every endpoint rebuild, report the elapsed scrape time for Decodo and Rayobyte separately. Time each attempt through extraction and validation with a monotonic clock. Identify the channel or other public fixture, options, page, sample size, failures and any skipped measurements. Keep proxy timing separate from end-to-end API latency and simulated throughput. Never infer deployed capacity from individual scrape times.

Every new or rebuilt endpoint must ship with an offline `node:test` script in `src/services/<platform>-<endpoint>.test.js`. Name the method and route in the tests. Exercise the public response and mock external providers, billing and Discord. The [morning runner](scripts/morning-endpoints.js) automatically includes every `*.test.js` under `src`. Run `npm run test:morning -- --dry-run` before handoff to confirm discovery without sending Discord alerts.

1. Add offline `node:test` coverage for success, invalid or partial results, proxy order and fallback where applicable, proxy bypass for ScrapeCreators-only routes, cooldowns, overload, billing, concurrency, cache opt-in and isolation, pagination and sanitized alerts. Mock paid services. Test priced options enabled, disabled and omitted, low balances, failed debits, free hits and shared duplicates. Inject simulated vendor errors and confirm no internal details reach customers.
2. Run `node --check server.js`, `npm test` and `git diff --check`. Review new files and `git status --short` for accidental secrets or generated artifacts.
3. When live verification is in scope and proxy paths are viable, test the primary with the paid fallback disabled, then simulate primary failure and verify the backup independently. Check actual fields and IDs. Keep paid calls limited and report their cost. Test Discord delivery separately from mocked alerts.
4. Report what changed, how to call the endpoint, tests run, missing fields, fallback dependencies and remaining setup. Distinguish local tests, simulated throughput and deployed results. Do not push, deploy, purchase services or send external test alerts without authorization.
