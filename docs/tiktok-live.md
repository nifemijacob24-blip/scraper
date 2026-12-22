# TikTok User Live

Send an authenticated GET /v1/tiktok/user/live?handle=aljazeera. A leading @ is optional. The response preserves success, credits_remaining, credits_charged, liveRoomUserInfo and liveRoom. There is no pagination or cache_max_age option. The service returns the public account and available room fields. Status 2 identifies a live room. Status 4 may retain details of an ended broadcast. A title or stream URL alone does not establish that a broadcast is live.

Each fresh verified lookup costs one customer credit, including confirmed offline results. Simultaneous duplicates sharing a lookup, provider cache hits and failures cost zero. The endpoint rejects incomplete or mismatched results. It stops for gated or private rooms. Missing data alone cannot confirm an offline account.

## Routing

1. Axios reads the public live page through Decodo using PROXY_URL, then Rayobyte using RAYOBYTE_PROXY_URL. The shared backup configuration also accepts OXYLABS_PROXY_URL when Rayobyte is absent. A valid SIGI_STATE response ends the lookup without launching Chromium or downloading playback media.
2. If neither HTTP request succeeds, only proxies that returned a recognizable TikTok page without room information are eligible for Playwright. The browser uses the shared queue. Redirects and unrecognized documents are skipped. Private and gated rooms stop the lookup.
3. [ScrapeCreators User Live](https://docs.scrapecreators.com/v1/tiktok/user/live/) uses SCRAPE_CREATORS_API_KEY and charges one provider credit per successful check.

Each attempt has a 10-second limit. Sequential attempts and queue wait can take longer. Each provider and method pauses independently for five minutes after three consecutive failures. Queue overload returns 503 without paid overflow.

## Verification

Run node --test src/services/tiktok-live.test.js for offline checks. In a local HTTP-only trial, Decodo redirected both @aljazeera and @tiktok to /in/about. Rayobyte returned an active room and an ended room in 2.419 s and 0.897 s respectively, with encoded document bodies of 63,104 and 63,916 bytes. The first integrated HTTP trial failed on both proxies. An independent repeat validated both rooms through Rayobyte in 2.182 s and 0.555 s. Decodo still redirected.

A final service check for @aljazeera took 4.589 s overall. Decodo took 2.066 s and Rayobyte took 2.520 s. Browser and paid fallback were disabled. These are individual observations, and neither proxy is guaranteed to return room data on every request.
