const test = require('node:test');
const assert = require('node:assert/strict');
const { discover, run } = require('../../scripts/morning-endpoints');

test('morning checks discover services and utilities and stay quiet on success', async () => {
    const files = discover();
    assert.ok(files.includes('services/youtube-channel.test.js'));
    assert.ok(files.includes('utils/public-api-errors.test.js'));
    const result = await run({ execute: () => null, notify: assert.fail });
    assert.deepEqual(result, { count: files.length, issues: [] });
});

test('morning checks continue after errors and send a single sanitized summary', async () => {
    const sent = [];
    const options = {
        list: () => ['services/one.test.js', 'services/two.test.js', 'utils/three.test.js'],
        execute(file) {
            if (file.includes('one')) throw Error('private details');
            return file.includes('two') ? 'timeout' : null;
        },
        notify: async alert => { sent.push(alert); return true; }
    };
    const result = await run(options);
    assert.equal(result.issues.length, 2);
    await run({ ...options, dryRun: true });
    assert.equal(sent.length, 1);
    assert.match(sent[0].errorMsg, /one.test.js.*runner error.*two.test.js.*timeout/s);
    assert.doesNotMatch(JSON.stringify(sent), /private details/);
});

test('missing tests and unavailable Discord fail the run', async () => {
    const empty = await run({ list: () => [], dryRun: true });
    assert.equal(empty.issues.length, 1);
    await assert.rejects(run({ list: () => [], notify: async () => false }), /delivery failed/);
});
