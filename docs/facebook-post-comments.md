# Facebook post comments

Send an authenticated `GET /v1/facebook/post/comments`. Set your key in the x-api-key header. For example, the following path requests the public comments for a group post.

```text
/v1/facebook/post/comments?url=https%3A%2F%2Fwww.facebook.com%2Fgroups%2F366190054572553%2Fposts%2F1893086895216187%2F&sort=all
```

- Supply a Facebook post URL in `url` or use a `feedback_id` from the post. The ID takes priority. URL-encode each query value.
- The optional `sort` is `most_relevant` by default. Use `all` for Facebook's unfiltered view.
- If `has_more` is true, send the returned `cursor` unchanged with the same target and sort. Omit the cursor to restart.

A successful fresh page costs one customer credit. Failures, provider cache hits and duplicates sharing an active lookup are free. A positive balance is required. The endpoint does not cache results or accept cache_max_age.

Responses include success, credits_remaining, credits_charged, target, cursor, has_more, total_returned and comments. Comments include id, text, created_at, stats and author. Stats include replies, total_reactions and reactions_breakdown. Reaction types and author details depend on what is public. The scraper uses exact counts or sums the returned reaction counts when the displayed total is abbreviated. Missing counts are null. Reply counts do not include reply bodies.

## Retrieval

First pages for /{name}/posts/ and group post or permalink URLs use Rayobyte and then Decodo over HTTP. The scraper checks the story permalink, feedback identity, selected comment view and page boundary. Facebook chooses which view is embedded. A different requested view requires fallback. A public attempt has a 9.3 second HTTP deadline, a ten-second validation budget and a 6 MiB cap.

[ScrapeCreators](https://docs.scrapecreators.com/v1/facebook/post/comments/) is the last fallback and handles cursor pages, feedback IDs and other supported links including reels, videos, photos and watch URLs. Its timeout is 9.8 seconds. Budget one provider credit per fresh managed lookup. Combined latency can exceed ten seconds.

Invalid input returns 400, insufficient balance 403, unavailable content 404, throttling 429, incomplete results 502, local overload 503 and timeouts 504. Discord warnings and final failures are grouped separately.

## Verification

Run `node --test src/services/facebook-post-comments.test.js` offline. Fresh public first pages used one independent attempt per cell with paid fallback disabled. Timings include extraction and validation.

| Fixture | Sort | Decodo | Rayobyte | Comments |
| --- | --- | --- | --- | --- |
| [NASA post](https://www.facebook.com/NASA/posts/pfbid02ZeBHNLemd6Lw13J9rrz2Yq8dcAF1oB7wFjwcpQkMMyZsMRNeKJZyfDDhp463LRbHl) | most_relevant | 6.122 s | 6.116 s | 10 |
| Python Programming post 1594476261743920 | most_relevant | 1.674 s | 1.229 s | 3 |
| Python Programming post 1893086895216187 | all | 1.637 s | 1.479 s | 3 |

An earlier Rayobyte group lookup timed out at 9.410 s. The initial NASA response exceeded the original 4 MiB probe budget. Reel 753347914167361 returned no usable comments over HTTP in 4.803 s on Decodo and 6.422 s on Rayobyte. Browser checks timed out in 9.159 s on Decodo and found no public comments in 9.362 s on Rayobyte.

The NASA pagination check returned ten comments on Decodo in 6.727 s and ten new comments with the managed cursor in 1.794 s. Two managed reel pages returned ten comments each in 6.979 s and 4.872 s. Neither pair repeated IDs. Three managed requests reported one credit each. Feedback-ID and other link formats were not verified live. These timings exclude the customer HTTP and billing layers.
