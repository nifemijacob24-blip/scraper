// Live proxy traffic. No managed key, customer database or external alerts.
// node scripts/time-reddit-details.js javascript [30d | --browser]
require('dotenv').config({ quiet: true });
const { performance } = require('node:perf_hooks');
const { createLookup } = require('../src/services/reddit-details');

async function main() {
    const [name = 'javascript', option] = process.argv.slice(2);
    const browser = option === '--browser';
    const age = browser ? undefined : option;
    if (!/^[a-z0-9_]{2,21}$/i.test(name) || (age !== undefined && !['1d', '3d', '7d', '14d', '30d'].includes(age))) {
        console.error('Use a subreddit name and an optional cache age such as 1d or --browser.');
        process.exitCode = 1;
        return;
    }
    for (const [provider, setting] of [['Decodo', 'PROXY_URL'], ['Rayobyte', 'RAYOBYTE_PROXY_URL']]) {
        const proxy = process.env[setting]?.trim();
        if (!proxy || (setting === 'RAYOBYTE_PROXY_URL' && proxy === process.env.PROXY_URL?.trim())) {
            console.log(provider, 'skipped, missing or duplicate proxy');
            process.exitCode = 1;
            continue;
        }
        const warnings = [];
        const lookup = createLookup({
            env: { [setting]: proxy },
            ...(browser && { read: async () => null }),
            notify: ({ stage, statusCode }) => warnings.push({ stage, statusCode })
        });
        const start = performance.now();
        const report = { provider, name, cache_max_age: age || 'fresh', browser, warnings };
        try {
            const d = await lookup(name, age, { id: 'sample', credits: 1 }, async () => 0);
            Object.assign(report, {
                result: d.cached ? 'dated' : 'live', cached_at: d.cached_at,
                subreddit_id: d.subreddit_id, display_name: d.display_name, subscribers: d.subscribers,
                weekly_active_users: d.weekly_active_users, weekly_contributions: d.weekly_contributions,
                created_at: d.created_at, description_length: d.description.length,
                rules_length: d.rules.length, icon: Boolean(d.icon_img), header: Boolean(d.header_img)
            });
        } catch {
            report.result = 'failed';
            process.exitCode = 1;
        }
        report.elapsed_ms = Math.round(performance.now() - start);
        console.log(JSON.stringify(report));
    }
}

main().catch(() => {
    console.error('Unable to run the subreddit details check.');
    process.exitCode = 1;
});
