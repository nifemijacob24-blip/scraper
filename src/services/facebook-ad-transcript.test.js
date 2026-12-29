require('./facebook-ads-checks')('transcript');

const test = require('node:test');
const assert = require('node:assert/strict');
const { createAdsLookup } = require('./facebook-ads');

test('GET /v1/facebook/adLibrary/ad/transcript accepts explicit absence for free and rejects empty speech', async () => {
    const response = { success: true, ad_id: '12', transcript_available: false, transcript: null };
    const lookup = createAdsLookup('transcript', { env: { SCRAPE_CREATORS_API_KEY: 'test' },
        fetchPage: async () => response, notify: () => {} });
    const target = { id: '12', cache_max_age: '1d' };
    const absent = await lookup(target, assert.fail, 1);
    assert.equal(absent.credits_charged, 0);
    assert.equal(absent.data.transcript_available, false);
    response.transcript_available = true;
    await assert.rejects(lookup(target, assert.fail, 1), { statusCode: 502 });
    response.transcript = 'Hello';
    const available = await lookup(target, cost => assert.equal(cost, 1), 1);
    assert.equal(available.data.transcript, 'Hello');
});
