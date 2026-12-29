const test = require('node:test');
const assert = require('node:assert/strict');
const { checks, url } = require('./twitter-checks');
const { twitterTarget } = require('../twitter/routes');
const { normalize } = require('../scrapers/twitter');

const sample = { success: true, transcript: 'Example text' };
checks('transcript', { url }, sample, [{ url: 'https://x.com/user/status/0' }]);

test('video transcript rejects empty or blocked content and keeps cache metadata', () => {
    const q = twitterTarget('transcript', { url: url + '/video/1?ref=share' });
    for (const transcript of [null, ' ', '<html>blocked']) {
        assert.throws(() => normalize('transcript', { ...sample, transcript }, q));
    }
    const hit = normalize('transcript', { ...sample, cached: true, cached_at: '2026-01-01' }, q);
    assert.equal(hit.data.cached_at, '2026-01-01');
    assert.equal(hit.data.transcript, sample.transcript);
});
