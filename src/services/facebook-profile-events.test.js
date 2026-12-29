const test = require('node:test');
const assert = require('node:assert/strict');
const { checks, url, charge, options, proxies } = require('./facebook-profile-checks');
const { normalize } = require('../scrapers/facebook-profile-events');
const { createLookup } = require('./facebook-profile');
const event = id => ({ id, name: 'Event', url: 'https://www.facebook.com/events/' + id + '/', start_timestamp: 1700000000 });
const sample = { success: true, events: [event('123')], total_count: 2, has_next_page: true, cursor: 'opaque+/=' };
checks('profileEvents', { url }, sample, [{ url, cursor: ' ' }]);

test('event pagination bypasses proxies, supports omitted totals and validates empty pages', async () => {
    let reads = 0;
    const lookup = createLookup('profileEvents', { ...options, env: proxies, read: () => { reads++; },
        fetchPage: async q => {
            if (!q.cursor) return sample;
            assert.equal(q.cursor, sample.cursor);
            return { success: true, events: [event('456')], has_next_page: false };
        } });
    const a = (await lookup({ url }, charge, 1)).data;
    const b = (await lookup({ url, cursor: a.cursor }, charge, 1)).data;
    assert.deepEqual([a.events[0].id, b.events[0].id], ['123', '456']);
    assert.equal(b.total_count, null);
    assert.equal(b.has_next_page, false);
    assert.equal(reads, 0);
    assert.throws(() => normalize(sample, { url, cursor: a.cursor }));
    assert.throws(() => normalize({ ...sample, events: [] }, { url }));
    assert.throws(() => normalize({ ...sample, events: [event('1'), event('1')] }, { url }));
    assert.equal(normalize({ success: true, events: [], total_count: 0, has_next_page: false }, { url }).data.events_returned, 0);
});
