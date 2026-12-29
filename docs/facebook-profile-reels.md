# Facebook profile reels

`GET /v1/facebook/profile/reels?handle=pacemorby`

Send a Facebook page handle (optional @) or a profile URL in `url`. The handle takes precedence.
To continue, send the same profile with both `cursor` and `next_page_id` from the previous response.
URL-encode each token once. Stop when `has_more` is false. Omit both to restart.

Each successful fresh page costs one customer credit. Concurrent duplicates sharing a lookup, provider cache hits and failures cost zero. This route rejects `cache_max_age` and stores no pages.

The response includes the normalized profile URL, both pagination tokens, `has_more`, `total_returned`, `reels`, success and customer billing fields.
Each reel includes story, post and video IDs, URL, description, creation time, stats, media, feedback ID, music and author.
Public extraction leaves views and music null. Facebook may only display rounded plays. Verification, images, media and duration can also be null.

## Operations

First pages use the public reels tab over HTTP through Rayobyte then Decodo, with ScrapeCreators as fallback.
Only the initial collection is embedded. Continuations go directly to ScrapeCreators with both tokens.
Each attempt has a ten-second limit. No browser is used in production.

Live verification on pacemorby used one final first-page sample per proxy with paid fallback disabled.
Decodo took 2.761 s and Rayobyte took 4.477 s through validation. Both returned 10 reels with the same first video ID.
One managed continuation from Decodo returned 10 more reels with no repeated video IDs and cost one provider credit.
These timings exclude API and database work. The NASA probe yielded no usable feed via HTTP (4.670 s and 4.056 s) or browser (9.311 s and 9.265 s), in the same proxy order.

### Direct pagination checks

On pacemorby, the public reels tab contained no next-page link. Each HTTP probe below used the same profile and the tokens from that proxy's first page. Times include parsing and validation.

| Request to the reels tab | Decodo | Rayobyte | Result on both |
| --- | ---: | ---: | --- |
| Initial page | 3.639 s | 3.753 s | 10 reels |
| `cursor` and `next_page_id` | 2.232 s | 2.213 s | All 10 IDs repeated, same cursor |
| `after` set to cursor | 2.370 s | 1.752 s | All 10 IDs repeated, same cursor |

Four anonymous browser attempts per proxy yielded no second batch within ten seconds.
In the scroll test, Decodo showed no reel links by 9.697 s. Rayobyte rendered ten and three scrolls yielded no additional links by 9.738 s.
The paid fallback was disabled for these checks. The [provider documentation](https://docs.scrapecreators.com/v1/facebook/profile/reels/) describes the continuation parameters but does not disclose how it retrieves the next batch.

Run `node --test src/services/facebook-profile-reels.test.js` for offline coverage.
