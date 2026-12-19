const test = require('node:test');
const assert = require('node:assert/strict');
const { publicApiErrors, unexpectedApiError } = require('./public-api-errors');

function response(statusCode, retryAfter) {
    const res = {
        statusCode, get: () => retryAfter, json: body => body,
        status(code) { this.statusCode = code; return this; }
    };
    publicApiErrors({}, res, () => {});
    return res;
}

test('API failures drop provider errors, account details and diagnostics across statuses', () => {
    const raw = 'ScrapeCreators Decodo Rayobyte OpenAI https://example.org/secret';
    for (const code of [200, 400, 401, 403, 404, 409, 422, 429, 500, 502, 503, 504]) {
        for (const error of [raw, { message: raw }, '400 Bad Request: Missing required parameter ' + raw]) {
            const result = response(code).json({ success: false, error, details: [raw],
                stack: raw, message: raw, credits_remaining: 123, credits_charged: 0 });
            assert.deepEqual(Object.keys(result).sort(), ['credits_charged', 'error', 'success']);
            assert.doesNotMatch(JSON.stringify(result), /scrapecreators|decodo|rayobyte|openai|https|secret/i);
            assert.ok(result.error.length);
        }
    }
});

test('customer guidance retains useful parameters, prices and retry time', () => {
    const message = (code, error) => response(code).json({ success: false, error }).error;
    assert.match(message(400, 'Invalid cache_max_age.'), /1d.*30d/);
    assert.match(message(400, "400 Bad Request: Missing required parameter 'userId'."), /userId/);
    assert.match(message(403, 'Insufficient credits. A fresh post with media download requires 11 credits.'), /11 credits/);
    assert.match(message(409, 'Timeline changed. Restart pagination.'), /Restart pagination/);
    assert.match(response(503, '5').json({ success: false }).error, /5 seconds/);
    assert.match(message(504, 'private details'), /timed out/);
});

test('uncaught errors are safe and successful customer data passes through unchanged', () => {
    const res = response(200);
    const body = { success: true, data: { caption: 'User-generated text about OpenAI' } };
    assert.equal(res.json(body), body);
    const result = unexpectedApiError(Error('secret'), {}, res, assert.fail);
    assert.equal(res.statusCode, 500);
    assert.doesNotMatch(result.error, /secret/);
});
