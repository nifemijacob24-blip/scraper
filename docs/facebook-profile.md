# Facebook profiles, posts, events and transcripts

All four GET routes require the existing API key. Each fresh successful lookup or page costs one customer credit. Failures, concurrent duplicates sharing an in-flight request and cache hits are free. Each response includes `success`, `credits_charged` and, on success, the customer's `credits_remaining`.

| Route example | Inputs and response |
| --- | --- |
| `/v1/facebook/profile?handle=pacemorby` | Accepts `handle` or `url`. Returns the handle, URL, name, intro, category, likes, followers, talking_about, images and available contact and rating details. |
| `/v1/facebook/profile/posts?pageId=100063669491743` | Accepts `pageId`, `handle` or `url`, in that order. Returns target, cursor, has_more, total_returned and posts. |
| `/v1/facebook/profile/events?handle=brickyardoldtown` | Accepts `handle` or `url`. Returns URL, cursor, has_next_page, total_count, events_returned and events with timing, status, creator, place and media. |
| `/v1/facebook/post/transcript?url=https%3A%2F%2Fwww.facebook.com%2Freel%2F1466739332282909` | Accepts a Facebook post, video, watch or reel URL. Returns URL, transcript text, cached and cached_at. |

Handles may start with `@` and take precedence over profile URLs. For posts and events, retain the original target and send the returned `cursor` URL-encoded once. Stop on a false continuation flag. To restart, omit the cursor. Page size varies. Neither feed caches pages or saves history.

Only transcripts support `cache_max_age`. Omit it for a fresh request or use `1d`, `3d`, `7d`, `14d` or `30d`. A hit from the managed service is never written to the local cache. Unsupported cache options return HTTP 400.

## Retrieval and limitations

- Profile and first-page posts use public Facebook HTTP through Rayobyte, then Decodo, then ScrapeCreators. Numeric URLs can redirect to handles. The profile ID must match the requested numeric ID. Missing counts stay null. Facebook may display rounded follower counts. Profile contact details, post video details and comment previews may be absent.
- The public timeline supplied one post for the test account. Its cursor worked with [managed profile posts](https://docs.scrapecreators.com/v1/facebook/profile/posts/). The next three posts started at the second ID from the managed first page. Passing the cursor to the public tab repeated the first story. Browser probes did not obtain a longer timeline within the time budget. All cursor requests use the managed service.
- Profile events use [GetAnyAPI](getanyapi.md) for all pages. Pass the returned cursor unchanged. A missing total stays null.
- For numeric video IDs the transcript scraper retrieves the matching video's default public caption track from Facebook's CDN. It downloads no video or audio. Both HTTP requests share a deadline. Links without a usable video ID go directly to [managed transcripts](https://docs.scrapecreators.com/v1/facebook/post/transcript/). Missing public captions fall back to the managed service. Empty transcripts are never billed as successful results.
- All four routes use shared lookup limits, a ten-second ceiling per provider and sanitized alerts. Production requests do not start a browser.

## Local live checks

One timed sample per proxy per row. The profile and post fixtures used pacemorby. Transcript checks used the same video in both URL forms. Timings are local retrieval and validation times, excluding authentication, queueing, billing and notification delivery.

| Lookup | Decodo | Rayobyte | Observed result |
| --- | ---: | ---: | --- |
| Profile | 2.182 s | 6.110 s | Same name, 139982 followers, profile and cover images |
| Posts by handle | 2.118 s | 5.656 s | Same first ID 1895421642590134 and a continuation cursor |
| Posts by numeric pageId | 2.903 s | 4.745 s | Same first ID after redirect to handle |
| Reel transcript, 1466739332282909 | 1.981 s | 3.170 s | 923 characters |
| Video transcript, pacemorby/videos/1466739332282909 | 1.486 s | 1.843 s | 923 characters |
| Events tab, brickyardoldtown, exploratory extraction only | 1.999 s | 2.106 s | Eight events, unusable public pagination |

The managed events retest yielded two batches of eight with no overlap. Managed verification cost nine provider credits in total, including the profile, posts and events probes and retests. The rejected public event cursor cost zero. Transcript fallback was mocked. No external test alerts were sent.

Run the offline tests with `node --test src/services/facebook-profile.test.js src/services/facebook-profile-posts.test.js src/services/facebook-profile-events.test.js src/services/facebook-post-transcript.test.js`.
