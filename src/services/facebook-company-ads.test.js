require('./facebook-ads-checks')('company');

const test = require('node:test');
const assert = require('node:assert/strict');
const { createQueue, ProfileBusyError } = require('./instagram-capacity');
const { createAdsLookup, endpoints } = require('./facebook-ads');

test('GET ' + endpoints.company + ' identifies the saturated queue and never pays for overflow', async () => {
    for (const [queue, waiting, reason] of [['browser', 0, 'is full'], ['lookup', 1, 'wait timed out']]) {
        const alerts = [];
        const run = createQueue(1, waiting, 5, queue);
        let release;
        const active = run(() => new Promise(resolve => { release = resolve; }));
        const lookup = createAdsLookup('company', {
            env: { PROXY_URL: 'decodo', SCRAPE_CREATORS_API_KEY: 'fixture' },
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
