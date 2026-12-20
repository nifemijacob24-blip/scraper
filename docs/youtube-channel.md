# YouTube channel details

`GET /v1/youtube/channel` uses the existing API key or Bearer authentication. It returns one profile. There is no pagination or media download option.

```http
GET /v1/youtube/channel?handle=YouTube
GET /v1/youtube/channel?channelId=UCBR8-60-B28hp2BmDPdntcQ
GET /v1/youtube/channel?url=https%3A%2F%2Fwww.youtube.com%2F%40YouTube
GET /v1/youtube/channel?q=%40YouTube&cache_max_age=1d
```

The lookup uses the first supplied identifier in this order.

| Parameter | Accepted form |
| --- | --- |
| `channelId` | A case-sensitive 24-character ID starting with `UC` |
| `handle` | A YouTube handle with or without `@` |
| `url` | A YouTube channel URL on youtube.com, www.youtube.com or m.youtube.com |
| `q` | Any of the three forms above |

Standard [YouTube channel URLs](https://support.google.com/youtube/answer/6180214?hl=en) include `/@handle`, `/channel/ID`, `/user/name` and `/c/name`. Legacy names need a matching owner URL or a verified YouTube channel redirect. Query strings and fragments are discarded. Login, consent and challenge pages cannot supply a profile.

## Response and billing

A successful response contains `success`, `credits_remaining`, `credits_charged`, `cached`, `cached_at` and the channel fields at the top level.

- Identity and profile fields include `channelId`, `channel`, `handle`, `name`, `avatar.image.sources`, `description` and `tags`.
- Statistics include `subscriberCount`, `videoCount`, `viewCount` and the corresponding `*CountText` strings. Numbers expanded from abbreviated labels are approximate. Missing numbers are null.
- About fields include `joinedDateText`, `country`, `links`, `store`, `merch`, `twitter`, `instagram`, `tiktok`, `snap`, `paypal` and `email`. Availability varies by channel. The public scraper never opens a gated email prompt. Unavailable fields are null and absent links produce an empty array.

A fresh result costs one customer credit. A positive balance is required. Identical simultaneous requests with the same freshness policy share one debit. The local cache and provider cache are free. Without `cache_max_age`, the service skips local cache reads and writes and omits that option from the fallback request. Use `1d`, `3d`, `7d`, `14d` or `30d` to opt in. The local cache holds up to 128 entries of at most 128 KiB each. Provider hits never seed it.

Failures cost zero. Check input on 400, credentials or balance on 403, and channel availability on 404. Retry later on 429, 502 or 504. On queue saturation, wait five seconds as specified by the 503 response and its `Retry-After` header.

## Operations

1. Decodo uses `PROXY_URL` unchanged. Axios reads the public channel document and requests About data when the channel header advertises a continuation. The attempt has a 12-second deadline, a 4 MiB document cap and a 1 MiB About cap.
2. Rayobyte uses `RAYOBYTE_PROXY_URL` for an independent attempt. On an untargeted password-authenticated `*.gw.rayobyte.com` gateway, this endpoint applies [US country targeting](https://docs.rayobyte.com/proxies/targeting/country/) to match the US English page. Explicit country and session settings are preserved. Consent redirects still fail the attempt. The legacy `OXYLABS_PROXY_URL` is eligible only when Rayobyte is unset. Proxy traffic is metered according to the configured plans.
3. [ScrapeCreators channel details](https://docs.scrapecreators.com/v1/youtube/channel/) uses `SCRAPE_CREATORS_API_KEY` as the last fallback. Its published price is one provider credit per fresh request. The timeout is 15 seconds. If the key is absent, public extraction still runs.

A confirmed missing channel, local saturation or a failed debit stops the request. Three consecutive failures pause that provider for five minutes for that identifier type. The service shares the Instagram lookup queue and does not launch a browser. Set `DISCORD_WEBHOOK_URL` for stage-specific warnings grouped over 60 seconds. The final failure has its own alert.

Run `node --test src/services/youtube-channel.test.js` for offline tests with simulated providers, billing and Discord.
