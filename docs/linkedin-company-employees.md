# LinkedIn company employees

Send an authenticated GET request to `/v1/linkedin/company/employees`. Supply your customer API key in the `x-api-key` header.

```http
GET /v1/linkedin/company/employees?company=stripe&jobTitle=CEO%20OR%20CTO&limit=3
```

| Parameter | Accepted input |
| --- | --- |
| company | Required company name or LinkedIn company URL, such as https://www.linkedin.com/company/stripe/ |
| jobTitle | Optional job title or Boolean expression such as CEO OR CTO |
| limit | Whole number from 1 to 10, default 10 |

Each successful fresh request costs **10 credits total**. The number of employees returned does not change the price. Failures, provider replays and simultaneous duplicates sharing the same lookup incur no additional charge. The route has no pagination or cache_max_age option.

The response contains success, credits_remaining, credits_charged and items. Each item includes a LinkedIn profile url. Optional fields include name, firstName, lastName, handle, image, jobTitle, companyId, companyUrl, city, location, country, countryCode, createdUtc, creator, influencer, openToWork and premium. Company IDs remain strings.

Invalid input returns 400, insufficient balance 403, no result 404, rate limits 429, upstream failures 502, local overload 503 and timeout 504. Failures include zero credits_charged. Retry local overload after five seconds.

## Operations

Configure GETANYAPI_KEY on the server. The route calls GetAnyAPI directly using POST /v1/run/linkedin.company_employees with a 9.8 second deadline. No proxies or secondary providers are used. Three consecutive temporary failures pause this operation for five minutes. Discord alerts are grouped separately for the provider, queue and endpoint.

Run `node --test src/services/linkedin-company-employees.test.js` for offline checks. Provider calls, conditional billing storage and alerts are simulated. No proxy timings apply.
