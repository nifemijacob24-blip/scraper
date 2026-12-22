# TikTok public browser checks

Run one command locally. Each uses proxy bandwidth and opens one isolated Chromium session per configured provider. Append Decodo or Rayobyte to limit the check to one provider.

    node scripts/check-tiktok-browser.js keyword
    node scripts/check-tiktok-browser.js users
    node scripts/check-tiktok-browser.js followers

The check uses Playwright Extra with the stealth plugin. It rotates English locale, Accept-Language and viewport between visits and leaves the remaining headers to Chromium. It uses the shared lookup and browser queues within the script process. Keep the checks off the production process. No customer billing, Discord, managed provider or persistent browser state is involved.

The first page is checked for coffee in Videos and Users and for @tiktok in Followers. The check watches network responses for the requested query or public profile. A candidate count means the response has enough structure to investigate further. Before enabling any browser path, verify the entire response contract and at least two pages with compatible continuation. Stop at login, verification prompts or private content. A missing response is never evidence of an empty list.

## Local observations

The initial stealth experiment tried each combination once. Times include browser startup, navigation and observation, excluding browser shutdown. The initial waits were shorter than those used in the follow-up checks.

| Public page | Decodo | Rayobyte |
| --- | --- | --- |
| Videos | 17.29 s | 18.07 s |
| Users | 16.74 s | 17.85 s |
| Followers | 20.92 s | 22.16 s |

None returned a usable list. Both providers loaded the correct public profile. Follow-up checks with full Chromium produced the following outcomes. Each cell describes one attempt. The Rayobyte video check was skipped in this round.

| Public page | Decodo | Rayobyte |
| --- | --- | --- |
| Videos | Login prompt after 32.15 s | Skipped |
| Users | HTTP 200, unreadable JSON after 20.67 s | No list after 42.39 s |
| Followers | Interaction timeout after 10.85 s | Error page after clicking Followers, 25.89 s |

These are individual local observations. They do not establish proxy quality or deployed throughput. Keep the three endpoints on the managed provider. Run node --test src/services/tiktok-browser.test.js for offline checks.
