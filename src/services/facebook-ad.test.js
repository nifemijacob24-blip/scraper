require('./facebook-ads-checks')('ad');

const test = require('node:test');
const assert = require('node:assert/strict');
const { chromium } = require('playwright');
const { readLibrary } = require('../scrapers/facebook-ad-library');
const { adsTarget } = require('../facebook/ads');

test('GET /v1/facebook/adLibrary/ad preserves URL IDs and closes Chromium after success or failure', async t => {
    const url = 'https://www.facebook.com/ads/library/?id=123';
    const target = adsTarget('ad', { url: url + '&ref=test' });
    assert.deepEqual(target, { id: '123' });
    assert.throws(() => adsTarget('ad', { id: '456', url }));
    assert.throws(() => adsTarget('ad', { url: url + '&id=456' }));
    let closed = 0, status = 200, guard;
    const page = {
        route: async (_, callback) => { guard = callback; },
        goto: async address => assert.equal(address, url),
        waitForResponse: async () => ({
            status: () => status, url: () => url, headers: () => ({ 'content-type': 'text/html' }),
            body: async () => Buffer.from('document')
        })
    };
    t.mock.method(chromium, 'launch', async () => ({ newPage: async () => page, close: async () => { closed++; } }));
    const read = () => readLibrary(target, 'http://proxy.test');
    assert.equal(await read(), 'document');
    for (const [type, address] of [['media', 'https://video.fbcdn.net/movie'], ['document', 'https://www.facebook.com/login/']]) {
        assert.equal(await guard({ request: () => ({ url: () => address, resourceType: () => type }),
            abort: async () => 'blocked', continue: assert.fail }), 'blocked');
    }
    status = 403;
    await assert.rejects(read);
    assert.equal(closed, 2);
});
