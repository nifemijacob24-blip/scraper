# LinkedIn profile

Send an authenticated `GET /v1/linkedin/profile?handle=williamhgates`. The endpoint also accepts a full profile URL in `url`, a leading @ or an `in/` prefix. The URL takes precedence. The route strips tracking parameters and requests the canonical HTTPS profile on www.linkedin.com.

Each fresh result costs one customer credit. Concurrent duplicates sharing a lookup, provider cache hits and failures are free. No local caching or pagination is supported. Omit `cache_max_age`. A positive balance is required.

## Public data and fallback

The scraper requests the public profile HTML through Rayobyte and then Decodo if necessary. Each HTTP attempt has a 9.4 second deadline and a 3 MiB limit. The scraper checks the canonical URL, structured Person URL, visible heading, follower count and supporting profile information. It never signs in. It does not use Playwright.

[ScrapeCreators](https://docs.scrapecreators.com/v1/linkedin/profile/) remains the final fallback when public data fails validation or cannot be retrieved. Budget one provider credit for a fresh fallback. Its timeout is 10 seconds. The full chain can take longer. Each stage pauses for five minutes after three consecutive temporary failures. Discord warnings are grouped by stage.

The response includes success, credits_remaining, credits_charged, name, image, location, followers, connections, about, url, recentPosts, experience, education, articles, recommendations and similarProfiles. LinkedIn may shorten or mask public information. The public path returns only visible post cards and structured articles. Recommendations and similar profiles are available only from the fallback. Empty arrays indicate no data returned for that section. Missing optional sections never trigger a paid call.

Invalid input returns 400, low balance 403, unavailable profiles 404, throttling 429, upstream failures 502, queue overload 503 and timeout 504.

## Verification

Run `node --test src/services/linkedin-profile.test.js` offline. Local fresh HTTP checks for williamhgates used one independent lookup per proxy with managed access, real billing and notifications disabled. Decodo took 2.744 seconds and Rayobyte took 5.058 seconds through validation. Both supplied the matching profile, image, follower count, three work entries, one school and ten recent posts. A separate preliminary Decodo check for satyanadella found matching public structured data in 2.524 seconds. These measurements do not establish production throughput.
