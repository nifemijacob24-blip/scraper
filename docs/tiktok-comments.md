# TikTok video comments

Send an authenticated GET /v1/tiktok/video/comments?url=https%3A%2F%2Fwww.tiktok.com%2F%40scout%2Fvideo%2F6718335390845095173. Set trim=true for fewer profile and comment fields. Continue with the returned numeric cursor while has_more is true. Omit cursor to start over. Use the same URL across pages. This route does not support cache_max_age.

The response includes success, credits_remaining, credits_charged, has_more, cursor, total and comments. Missing totals are null. Comments use string cid and user.uid values and include text, available engagement counts and profile fields. Both paths select public fields instead of forwarding arbitrary provider metadata. Media attachments, embedded replies and internal ranking fields are omitted.

Fresh pages cost one customer credit. Simultaneous duplicates, provider cache hits, requests with a reported provider cost of zero and failed lookups are free. No page history is saved.

## Routing

All pages and short links use ScrapeCreators directly through SCRAPE_CREATORS_API_KEY. The Decodo browser experiment exceeded the 10-second cutoff and was removed. Each provider call has a 10-second deadline. Queue time is separate. Timeouts return HTTP 504 and cost zero customer credits.

Run node --test src/services/tiktok-comments.test.js to verify routing, billing and timeout handling offline.
