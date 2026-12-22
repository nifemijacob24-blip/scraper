# Reddit subreddit details

Send `GET /v1/reddit/subreddit/details?subreddit=javascript` with your API key in the `x-api-key` header.

Pass a community name, `r/name` or a Reddit community URL in `subreddit`. Use the community's original capitalization for compatibility with the fallback. The aliases `name` and `url` also work. Priority is `url`, `subreddit`, then `name`. There is no pagination.

Fresh requests cost one credit after validation. Concurrent duplicates and cache hits are free. A positive balance is required. For a zero-cost hit, the original collection time still determines whether the data is eligible.

### Freshness

- Omit `cache_max_age` for a live lookup. This skips local cache reads and writes, skips dated directory data and rejects cached fallback responses.
- Set `cache_max_age` to `1d`, `3d`, `7d`, `14d` or `30d` to allow results up to that age. For example, `GET /v1/reddit/subreddit/details?subreddit=javascript&cache_max_age=30d` accepts a record at most 30 days old.
- After a local miss, the service checks the [Arctic Shift public subreddit directory](https://github.com/ArthurHeitmann/arctic_shift/blob/master/api/README.md#subreddits) through the configured proxy. It checks the exact name and ID, public visibility, original retrieval time, creation date, subscriber count and sidebar guidance. The separate rules archive has a different collection date and is not merged into the profile.
- If the directory confirms a public community's identity but lacks eligible details, the proxy can read a [SubMouse public profile](https://submouse.com/r/javascript/). The page must match the community name and creation date. The exact subscriber count must be dated to the same UTC day as the page update. Age is measured from midnight UTC on that day. For example, `GET /v1/reddit/subreddit/details?subreddit=javascript&cache_max_age=1d` permits this source for up to one day.
- SubMouse supplies a description and rule titles. If the list is truncated, the service requires a community-published guidelines link from the directory. Rules and links can be older than the subscriber count. Weekly counts and the header image are null.
- An eligible dated result has `cached: true`, the directory retrieval time or SubMouse publication time in `cached_at` and `credits_charged: 0`. The service never resets the record's age. If no eligible result exists, the lookup proceeds to live sources and can cost one credit.

## Successful response

- success, credits_remaining, credits_charged, cached and cached_at describe the request. Fresh responses have cached_at set to null.
- `subreddit_id` is Reddit's community ID, for example `t5_2qh30` for r/javascript. `display_name` preserves capitalization. `subscribers` is the exact subscriber total or null when Reddit supplies both weekly counts in its place.
- weekly_active_users and weekly_contributions are null when absent. Current online counts cannot substitute for weekly totals.
- `description` uses the public summary or sidebar text. `rules` can contain public rule titles, a sidebar rules section, a community-published link to its own guidelines or the fallback's rule text. A verified empty Reddit rules list becomes an empty string.
- icon_img and header_img may be null. advertiser_category and submit_text may be empty. created_at is an ISO timestamp.

## Availability

1. Decodo (`PROXY_URL`) reads community details from the public community page.
2. Rayobyte (`RAYOBYTE_PROXY_URL`) tries independently if the first attempt fails. Only when this setting is absent can `OXYLABS_PROXY_URL` supply the single legacy backup. Duplicate proxies are skipped.
3. [ScrapeCreators subreddit details](https://docs.scrapecreators.com/v1/reddit/subreddit/details/) uses `SCRAPE_CREATORS_API_KEY` and a 20-second timeout. Budget one provider credit for a fresh fallback. Provider cache hits are free and never refresh the local cache.

The first validated result wins. Generic upstream 403s, challenges, timeouts and incomplete responses advance to the next available stage. Each proxy's directory, SubMouse and live checks have independent five-minute cooldowns after three consecutive failures. The managed fallback has its own cooldown. A confirmed unavailable community, invalid request, full queue or failed debit stops the request. Multiple attempts never increase the one-credit customer price.

### Public scraping

No Reddit account or API credentials are required. The service requests the public Reddit community page with Axios, with an eight-second deadline and a 4 MiB limit. It reads the modern community header or classic sidebar and uses Playwright only for a public page requiring rendering. Login prompts, challenges and unrelated pages fail immediately. An HTTP 200 alone is insufficient. When Reddit blocks anonymous traffic, fresh requests can still reach ScrapeCreators. The dated directory can satisfy an opt-in request only while its original record is within the requested window. It cannot satisfy a fresh request.

### Browser requirements

Playwright requires Chromium, installed by the project's postinstall script. The shared browser queue defaults to one active task and four waiting. Browser launch has an eight-second timeout, with up to 15 seconds for page work after launch. Images, stylesheets, fonts and media are skipped. Queue overload returns HTTP 503 with `Retry-After: 5` and zero charges.

Playwright waits for the rendered community header and rules or the classic sidebar. The result must identify the requested community and supply its ID, valid counts, creation time and rules or a guidelines link.

Errors include success set to false, an error message and zero credits charged. Check input on 400 and credentials or balance on 403. A 404 means unavailable. Retry later on 429, 502 or 504. For 503 wait five seconds.

### Operations

Configure `DISCORD_WEBHOOK_URL` for alerts. A failed stage sends a warning even when the next stage succeeds. Queue overload and final lookup failure have independent alerts. Repeats for each stage are grouped for 60 seconds. A rejected provider key or exhausted provider balance is reported internally and never treated as a customer balance failure.

Use `node scripts/time-reddit-details.js javascript` for a fresh anonymous check. Append `1d` to allow dated records or `--browser` to test the live Playwright path directly. The script measures one lookup per configured proxy with the managed fallback, database and webhook disabled. Proxy traffic may incur fees. A result of `dated` verifies only the opt-in path. A failed extraction sets a nonzero exit code.
