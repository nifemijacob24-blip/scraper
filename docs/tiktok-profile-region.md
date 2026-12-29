# TikTok Profile Region

Send an authenticated GET /v1/tiktok/profile/region?handle=stoolpresidente. A leading @ is optional. The response includes success, handle, profile_url, region, credits_remaining and credits_charged. The region is the profile's two-letter country code. It does not establish the creator's current physical location.

This endpoint has no pagination or cache_max_age option. A successful fresh lookup costs one customer credit. Failed requests, provider cache hits and simultaneous duplicates sharing the same lookup are free.

[GetAnyAPI](getanyapi.md) provides the region. The service checks that the returned handle and URL identify the requested profile. It never infers a region from the proxy or language.

## Verification

Run node --test src/services/tiktok-profile-region.test.js offline. Local checks for @tiktok with no additional options produced no verified profile region. One attempt per method and proxy gave these timings.

| Method | Decodo | Rayobyte |
| --- | --- | --- |
| HTTP | Redirect in 3.090 s | No profile data in 6.115 s |
| Playwright | Unexpected navigation in 6.220 s | No verified region in 9.631 s |

Two additional Rayobyte HTTP checks for @stoolpresidente returned no profile data in 0.839 s and 2.826 s. A single live managed check through the service returned US for that handle in 7.281 s and reported one provider credit. Billing and notifications were simulated.
