const test = require('node:test');
const assert = require('node:assert/strict');
const axios = require('axios');
const { following } = require('../tiktok/following');

test('GET /v1/tiktok/user/following preserves two-credit pricing and validates pagination and failures', async t => {
    const env = { GETANYAPI_KEY: 'fixture' };
    const costs = [], logs = [], calls = [];
    const handler = following({ env, notify: () => {},
        chargeProfile: async (user, cost) => { costs.push(cost); return user.credits - cost; },
        logApiRequest: async (_, path, cost) => logs.push([path, cost]) });
    t.mock.method(axios, 'post', async (path, input) => {
        calls.push(input);
        assert.ok(path.endsWith('/tiktok.following'));
        return { data: { output: { found: true, data: { following: [{ id: '42', handle: 'example' }], nextCursor: '11' } } } };
    });
    function send(query, credits = 2) {
        const res = { locals: {}, status(code) { this.code = code; return this; }, json(body) { return { ...body, code: this.code }; } };
        return handler({ method: 'GET', query, user: { credits } }, res);
    }
    const q = { handle: '@Example' };
    assert.equal((await send({})).code, 400);
    assert.equal((await send(q, 1)).code, 403);
    assert.equal(calls.length, 0);
    const first = await send(q);
    assert.equal(first.credits_charged, 2);
    assert.equal(first.credits_remaining, 0);
    assert.equal(first.followings[0].uid, '42');
    assert.equal((await send({ ...q, min_time: first.min_time })).code, 502);
    assert.deepEqual(calls[1], { handle: 'example', cursor: '11', requireFields: ['nextCursor'] });
    assert.deepEqual(costs, [2]);
    assert.deepEqual(logs.map(a => a[1]), [0, 0, 2, 0]);
});
