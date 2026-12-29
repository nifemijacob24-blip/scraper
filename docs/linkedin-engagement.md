# LinkedIn comments, replies and reactions

Authenticate with your API key in the `x-api-key` header. Every endpoint requires `url`. Pass the full LinkedIn link as a single query parameter, including all comment identifiers. URLSearchParams or curl --data-urlencode handles the outer encoding.

| GET endpoint | Input | Options |
| --- | --- | --- |
| /v1/linkedin/post/comments | Public post URL | limit from 1 to 100, postedLimit |
| /v1/linkedin/post/reactions | Public post URL | limit from 1 to 100 |
| /v1/linkedin/comment/replies | Comment URL | Up to the 10 newest replies, no paging |
| /v1/linkedin/comment/reactions | Top-level comment URL | page starting at 1, up to 100 reactions per page |

The default limit is 100. The default postedLimit is `any`. Other choices are `24h`, `week`, `month`, `3months`, `6months` and `year`. Each fresh result costs **5 customer credits**, including each new page. Failures, provider replays and duplicates sharing a live request are free. A positive balance is required and a new lookup requires at least five credits. These routes reject cache_max_age and store no local result history.

## Example

Use an existing API base URL and customer API key. This example reads the comments, then asks for the replies to the first returned comment with a link. Two successful fresh calls cost 10 credits total.

```js
async function linkedin(path, params) {
    const url = new URL('/v1/linkedin/' + path, process.env.API_BASE_URL);
    url.search = new URLSearchParams(params).toString();
    const response = await fetch(url, { headers: { 'x-api-key': process.env.API_KEY } });
    const result = await response.json();
    if (!response.ok) throw Error(result.error);
    return result;
}

const comments = await linkedin('post/comments', {
    url: 'https://www.linkedin.com/feed/update/urn:li:activity:7510715600319467520',
    limit: 10,
    postedLimit: 'any'
});
const comment = comments.items.find(item => item.url);
if (comment) {
    const replies = await linkedin('comment/replies', { url: comment.url });
    console.log(replies.items.length);
}
```

Use a LinkedIn /posts/ or /feed/update/ link for a post. For a comment, copy the link to the comment or use the returned comment URL. Keep the dashCommentUrn parameter. If commentUrn is also present, its identifiers must match. A reply link resolves to its parent thread for replies. Comment reactions require a top-level comment link.

## Results

Successful responses contain `success`, `credits_remaining`, `credits_charged` and `items`. Identifiers remain strings. Optional data may be absent.

- Comments and replies include id and commentary. The response can include actor, url, createdUtc in Unix seconds, edited and engagement. Comments can include pinned. Replies can include postId, contentAnnotations and reaction counts.
- Reactions include actor and reactionType. A post reaction may include postId. A comment reaction may include commentUrn.
- Comment reactions include page and, when supplied, totalPages and totalResults. Increment page while it is below totalPages. If totals are unavailable, the response cannot establish how many pages remain.

Invalid parameters return 400. Insufficient credit returns 403. An explicit no-result response returns 404 with no customer debit. Rate limiting returns 429, invalid upstream data returns 502, local queue overload returns 503 with Retry-After 5, and timeouts return 504. Failed requests include success false, error and credits_charged zero.

## Operations

Configure GETANYAPI_KEY in the server environment and Azure App Service settings. These endpoints call GetAnyAPI directly by authenticated POST to /v1/run/linkedin.post_comments, linkedin.post_reactions, linkedin.comment_replies or linkedin.comment_reactions. The service disables proxies and redirects, applies a 9.8 second HTTP deadline and uses no secondary provider. Three consecutive temporary failures pause that operation for five minutes. Repeated alerts are grouped by endpoint and stage. No-result calls can still incur a provider charge.

The four offline test scripts use the example links in the supplied specifications. Provider traffic, billing storage and Discord are mocked. No proxy timings apply. Live GetAnyAPI verification requires the configured key.
