require('./facebook-ads-checks')('search');

const test = require('node:test');
const assert = require('node:assert/strict');
const { adsTarget } = require('../facebook/ads');
const { libraryUrl } = require('../scrapers/facebook-ad-library');

test('GET/POST /v1/facebook/adLibrary/search/ads maps filters and preserves opaque cursors', () => {
    const filters = { query: 'A+B & shoes', country: 'us', language: 'EN', status: 'all', media_type: 'VIDEO',
        start_date: '2025-01-01', end_date: '2025-04-01', sort_by: 'total_impressions',
        search_type: 'keyword_exact_phrase', ad_type: 'all', trim: false };
    const params = libraryUrl(adsTarget('search', filters)).searchParams;
    assert.equal(params.get('q'), filters.query);
    assert.equal(params.get('content_languages[0]'), 'en');
    assert.equal(params.get('start_date[min]'), filters.start_date);
    assert.equal(params.get('start_date[max]'), filters.end_date);
    assert.equal(params.get('media_type'), 'video');
    assert.equal(params.get('active_status'), 'all');
    const cursor = 'X+/='.repeat(600);
    assert.equal(adsTarget('search', { ...filters, cursor }).cursor, cursor);
    for (const patch of [{ country: 'USA' }, { status: 'INVALID' }, { media_type: [] }, { trim: 'yes' },
        { sort_by: 'wrong' }, { cursor: ' ' }, { end_date: '2024-01-01' }]) {
        assert.throws(() => adsTarget('search', { ...filters, ...patch }));
    }
});
