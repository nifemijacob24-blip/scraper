# TikTok video comments

Send an authenticated GET /v1/tiktok/video/comments?url=https%3A%2F%2Fwww.tiktok.com%2F%40scout%2Fvideo%2F6718335390845095173. Set trim=true for fewer profile and comment fields. Continue with the returned cursor unchanged while has_more is true. Omit cursor to start over. Use the same URL across pages. This route does not support cache_max_age.

The response includes success, credits_remaining, credits_charged, has_more, cursor, total and comments. Missing totals are null. Comments use string cid and, when available, string user.uid values and include text, available engagement counts and profile fields. Both paths select public fields instead of forwarding arbitrary provider metadata. Media attachments, embedded replies and internal ranking fields are omitted.

Fresh pages cost one customer credit. Simultaneous duplicates, provider cache hits, requests with a reported provider cost of zero and failed lookups are free. No page history is saved.

## Routing

[GetAnyAPI](getanyapi.md) handles video comments. Return the exact cursor from the preceding response for the next page. Each provider call has a ten-second deadline. Timeouts return HTTP 504 and cost zero credits.

Run node --test src/services/tiktok-comments.test.js to verify routing, billing and timeout handling offline.
