require('./facebook-ads-checks')('company');

const test = require('node:test');
const assert = require('node:assert/strict');
const { createQueue, ProfileBusyError } = require('./instagram-capacity');
const { createAdsLookup, endpoints } = require('./facebook-ads');

test('GET ' + endpoints.company + ' distinguishes two proxy warnings from final failure', async () => {
    const alerts = [];
    let failed = false;
    const lookup = createAdsLookup('company', {
        env: { PROXY_URL: 'dec', RAYOBYTE_PROXY_URL: 'ray', SCRAPE_CREATORS_API_KEY: 'fixture' },
        notify: event => alerts.push(event),
        read: async (_, proxy) => {
            if (proxy === 'dec') throw Error('page.goto: net::ERR_FAILED secret');
            return '<html>secret</html>';
        },
        fetchPage: async () => {
            if (failed) throw Error('secret');
            return { success: true, results: [], searchResultsCount: 0, credits_charged: 0 };
        }
    });
    const target = { pageId: '792279647524002', country: 'ALL', companyName: 'DORIGENN' };
    const result = await lookup(target, assert.fail, 1);
    assert.equal(result.credits_charged, 0);
    assert.deepEqual(result.data.ads, []);
    assert.deepEqual(alerts.map(e => [e.stage, e.warning, e.statusCode]),
        [['Decodo', true, 502], ['Rayobyte', true, 502]]);
    assert.match(alerts[0].errorMsg, /network failure after \d+ ms/);
    assert.match(alerts[1].errorMsg, /filters did not match/);
    failed = true;
    await assert.rejects(lookup(target, assert.fail, 1), { statusCode: 502 });
    assert.deepEqual(alerts.map(e => e.stage), ['Decodo', 'Rayobyte', 'ScrapeCreators', 'Endpoint']);
    assert.ok(!alerts.at(-1).warning);
    assert.doesNotMatch(JSON.stringify(alerts), /secret|fixture|DORIGENN|792279647524002/);
});

test('GET ' + endpoints.company + ' returns busy for global saturation or missing managed credentials', async () => {
    for (const [queue, waiting, reason] of [['browser', 0, 'is full'], ['lookup', 1, 'wait timed out']]) {
        const alerts = [];
        const run = createQueue(1, waiting, 5, queue);
        let release;
        const active = run(() => new Promise(resolve => { release = resolve; }));
        const lookup = createAdsLookup('company', {
            env: { PROXY_URL: 'decodo', SCRAPE_CREATORS_API_KEY: queue === 'lookup' ? 'fixture' : '' },
            [queue === 'browser' ? 'runBrowser' : 'runLookup']: run,
            notify: event => alerts.push(event), read: assert.fail, fetchPage: assert.fail
        });
        try {
            await assert.rejects(lookup({ pageId: '45' }, assert.fail, 1), ProfileBusyError);
            assert.deepEqual(alerts.map(e => [e.stage, e.statusCode, e.errorMsg]),
                [['Queue', 503, 'Facebook Ad Library ' + queue + ' queue ' + reason + '.']]);
        } finally {
            release();
            await active;
        }
    }
});
