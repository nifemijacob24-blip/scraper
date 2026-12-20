# Reddit subreddit details

Send `GET /v1/reddit/subreddit/details?subreddit=javascript` with your API key in the `x-api-key` header.

Pass a community name, `r/name` or a Reddit community URL in `subreddit`. Use the community's original capitalization for compatibility with the fallback. The aliases `name` and `url` also work. Priority is `url`, `subreddit`, then `name`. There is no pagination.

Fresh requests cost one credit after validation. Concurrent duplicates and cache hits are free. Omit cache_max_age for fresh data or choose 1d, 3d, 7d, 14d or 30d. A positive balance is required.

## Successful response

- success, credits_remaining, credits_charged, cached and cached_at describe the request. Fresh responses have cached_at set to null.
- `subreddit_id` is Reddit's community ID, for example `t5_2qh30` for r/javascript. `display_name` preserves capitalization. `subscribers` is required.
- weekly_active_users and weekly_contributions are null when absent. Current online counts cannot substitute for weekly totals.
- `description` uses the public summary or sidebar text. `rules` contains public rule titles, an explicitly labeled sidebar rules list or the fallback's rule text.
- icon_img and header_img may be null. advertiser_category and submit_text may be empty. created_at is an ISO timestamp.

## Availability

1. Decodo (`PROXY_URL`) reads Reddit's public `/r/{name}/about.json` and `/r/{name}/about/rules.json` with a combined 12-second timeout. If JSON fails, Playwright opens the public Old Reddit community page on the same proxy.
2. Rayobyte (`RAYOBYTE_PROXY_URL`) tries JSON and then Playwright independently if needed. A legacy Oxylabs configuration is used only when Rayobyte is absent.
3. [ScrapeCreators subreddit details](https://docs.scrapecreators.com/v1/reddit/subreddit/details/) uses `SCRAPE_CREATORS_API_KEY` and a 20-second timeout. Budget one provider credit for a fresh fallback. Provider cache hits are free and never refresh the local cache.

The first validated result wins. Generic upstream 403s, challenges, timeouts and incomplete responses advance to the next available stage. Each proxy's JSON and browser stages have independent five-minute cooldowns after three consecutive failures. The managed fallback has its own cooldown. A confirmed unavailable community, invalid request, full queue or failed debit stops the request. Multiple attempts never increase the one-credit customer price.

### Browser requirements

Playwright requires Chromium, installed by the project's postinstall script. The shared browser queue defaults to one active task and four waiting. Browser launch has an eight-second timeout, with up to 15 seconds for page work after launch. Images, stylesheets, fonts and media are skipped. Queue overload returns HTTP 503 with `Retry-After: 5` and zero charges.

The Old Reddit sidebar must identify the requested community and supply its ID, exact subscriber count and creation time. If there is no labeled rules list, the browser checks the community's public rules JSON. Missing rules data fails validation. An explicit empty rules array is valid. Old Reddit does not supply weekly counts through this parser, so those fields are null. A login, challenge or blocked page cannot supply a successful result.

Errors include success set to false, an error message and zero credits charged. Check input on 400 and credentials or balance on 403. A 404 means unavailable. Retry later on 429, 502 or 504. For 503 wait five seconds.
