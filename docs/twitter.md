# Twitter / X

These six GET routes use the existing API key. A successful fresh request costs one customer credit. Errors, cache hits and requests sharing an in-flight lookup are free. Each response includes `success` and `credits_charged`. Success also includes the customer's `credits_remaining`.

| Route example | Supported options | Result |
| --- | --- | --- |
| `/v1/twitter/profile?handle=NASA` | `cache_max_age` | Profile fields including string `rest_id`, account identity and `legacy` statistics |
| `/v1/twitter/profile/tweets?handle=NASA` | `trim` | `handle`, `total_returned`, `tweets` |
| `/v1/twitter/tweet?url=https://x.com/NASA/status/2137264126087016835` | `trim`, `cache_max_age` | Tweet fields including string `rest_id` and `legacy` text and engagement |
| `/v1/twitter/tweet/transcript?url=https://x.com/TheoVon/status/1854081606882857013` | `cache_max_age` | Cleaned URL and transcript text |
| `/v1/twitter/community?url=https://x.com/i/communities/1926186499399139650` | None | Community fields including `rest_id`, name and member count |
| `/v1/twitter/community/tweets?url=https://x.com/i/communities/1926186499399139650` | None | `url`, `total_returned` and tweets with author and stats |

Supply a handle with or without @. Both x.com and twitter.com URLs are accepted. URL-encode query values. None of these routes accepts a cursor. Profile tweets are a public selection, with no guarantee of chronological order or a fixed page size. The internal provider path for that route is [user-tweets](https://docs.scrapecreators.com/v1/twitter/user-tweets/).

Where supported, `trim=true` reduces tweet details. Omit it or set it to `false` for full available fields. Supported cache ages are `1d`, `3d`, `7d`, `14d` and `30d`. Only the three routes marked above use the opt-in result cache and report `cached` and `cached_at`. Other calls bypass all result caching. A fresh fetch cannot force X to refresh its own embedded timeline.

## Operations

- Profile, profile tweets and tweets with an author handle try X's public embedded timeline over HTTP through Rayobyte, then Decodo, then ScrapeCreators. Profile identity, tweet IDs and engagement are validated. Individual tweets absent from the timeline need fallback. An ID-only status URL goes straight to the managed service.
- Public responses omit unavailable account and tweet metadata, including some verification, edit, quoted post and bookmark details. Public tweet `views` is null. No extra paid call is made for optional fields.
- Community details and community tweets use [GetAnyAPI](getanyapi.md). Transcript requests continue to use ScrapeCreators. Empty transcripts fail without a customer debit.
- Requests use shared lookup limits, separate endpoint cooldowns, sanitized alerts and a ten-second maximum per provider. No production browser is used.

## Local verification

Each timing below is one local probe per proxy. These are extraction observations, excluding database, customer billing and API latency.

| Public probe | Decodo | Rayobyte | Outcome |
| --- | ---: | ---: | --- |
| NASA public timeline, initial inspection | 2.463 s | 3.141 s | 20 tweets, matching author and profile metrics |
| X profile HTML, NASA | 2.714 s | 1.986 s | No usable profile data |
| Tweet HTML, TheoVon 1916982720317821050 | 0.938 s | 0.397 s | No usable tweet data or transcript |
| Community HTML, 1926186499399139650 | 0.920 s | 0.387 s | No usable community or feed |
| Tweet browser probe | 9.565 s | 9.540 s | No matching tweet or captions |
| Community browser probe | 9.465 s | 9.529 s | No usable community or feed |

Both public single-tweet JSON probes returned HTTP 403. Both timeline proxies later returned HTTP 429. A final NASA timeline check after a five-minute cooldown still returned 429 via Decodo (2.512 s) and Rayobyte (2.295 s). Those responses prevented live verification of the final profile, profile tweets and individual-tweet normalizers. Offline checks exercise all three. Do not extrapolate capacity from successful samples.

The managed probes returned a community, 20 community tweets, profile data, tweet details with both trim settings, five profile tweets with both trim settings and a short transcript. Nine provider credits were confirmed. A longer transcript and an initial full profile-tweets request timed out before billing could be confirmed. No Discord test alert was sent.

Run the six `src/services/twitter-*.test.js` scripts with Node's test runner. The morning runner discovers them automatically.
