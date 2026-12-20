const test = require('node:test');
const assert = require('node:assert/strict');
const { createCachePool } = require('./result-cache');
const { universalCacheMiddleware } = require('../../cacheMiddleware');

const entry = data => ({ time: 42, data });

test('one byte budget covers separate endpoint caches and evicts least recently read results', () => {
    const create = createCachePool(12, 10);
    const a = create(10, 10);
    const b = create(10, 10);
    // Each one-character key plus a quoted three-byte value takes six bytes.
    a.set('x', entry('abc'));
    b.set('x', entry('def'));
    assert.deepEqual(a.get('x'), entry('abc'));
    b.set('y', entry('ghi'));
    assert.equal(b.get('x'), undefined);
    assert.equal(a.get('x').data, 'abc');
    assert.equal(b.get('y').data, 'ghi');
    assert.equal(b.set('z', entry('😀😀😀')), false);
    assert.equal(a.get('x').time, 42);
});

test('replacement, deletion and local caps release only their own entries', () => {
    const create = createCachePool(18, 2);
    const a = create(1, 6);
    const b = create(2, 9);
    a.set('x', entry('abc'));
    b.set('x', entry('xyz'));
    a.set('x', entry('abcd'));
    a.set('y', entry('a'));
    assert.equal(a.get('x'), undefined);
    assert.equal(b.get('x').data, 'xyz');
    assert.equal(a.delete('y'), true);
    assert.equal(a.delete('y'), false);
    b.set('z', entry('hello'));
    assert.equal(b.get('x').data, 'xyz');
    a.set('x', entry('a'));
    assert.equal(b.get('z'), undefined);
    assert.equal(a.set('x', entry('hello')), false);
    assert.equal(a.get('x').data, 'a');
});

test('serialized caches isolate mutations and skip non-JSON results without breaking responses', () => {
    const cache = createCachePool(1024, 10)(4, 256);
    const data = { items: ['original'] };
    cache.set('x', entry(data));
    data.items.push('changed');
    cache.get('x').data.items.push('another');
    assert.deepEqual(cache.get('x').data.items, ['original']);
    const loop = {};
    loop.self = loop;
    assert.equal(cache.set('loop', entry(loop)), false);
    assert.equal(cache.get('loop'), undefined);
});

test('legacy opt-in cache reuses data with the current balance and skips oversized entries', () => {
    function request(path, credits, size) {
        let result;
        const res = { statusCode: 200, status() { return this; }, json(body) { result = body; } };
        const req = { path, query: { cache_max_age: '1d' }, user: { credits } };
        universalCacheMiddleware(req, res, () => res.json({
            success: true, credits_remaining: credits - 1, credits_charged: 1, data: 'x'.repeat(size)
        }));
        return result;
    }
    assert.equal(request('/fixture', 30, 4).credits_charged, 1);
    assert.deepEqual(request('/fixture', 6, 4), {
        success: true, credits_remaining: 6, credits_charged: 0, data: 'xxxx'
    });
    request('/large', 30, 512 * 1024);
    assert.equal(request('/large', 6, 4).credits_charged, 1);
});
