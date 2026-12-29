const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { notifyFailure } = require('../src/utils/notifier');

const source = path.resolve(__dirname, '../src');

function discover() {
    return fs.readdirSync(source, { recursive: true })
        .filter(file => file.endsWith('.test.js'))
        .map(file => file.replaceAll('\\', '/')).sort();
}

function check(file) {
    // Keep the root .env and scheduler credentials out of test processes.
    const env = Object.fromEntries(Object.entries(process.env).filter(([key]) =>
        /^(path|systemroot|temp|tmp|tmpdir|home|userprofile|localappdata|appdata)$/i.test(key)));
    const result = spawnSync(process.execPath, ['--require', path.join(__dirname, 'offline-tests.js'),
        '--test-reporter=tap', path.join(source, file)], {
        cwd: source, env, encoding: 'utf8', windowsHide: true, timeout: 60000, maxBuffer: 2 * 1024 * 1024
    });
    // Only inspect the TAP summary. Never log or forward test output or exceptions.
    if (result.error?.code === 'ETIMEDOUT') return 'timeout';
    if (result.error || result.signal) return 'runner error';
    if (result.status !== 0) return 'failed';
    if (!/^# pass [1-9]\d*\r?$/m.test(result.stdout)) return 'no passing tests';
    if (/^# (?:skipped|todo|cancelled) [1-9]/m.test(result.stdout)) return 'incomplete';
    return null;
}

async function run({ list = discover, execute = check, notify = notifyFailure, dryRun = false } = {}) {
    const issues = [];
    let count = 0;
    try {
        const files = list();
        count = files.length;
        if (!files.some(file => file.startsWith('services/'))) issues.push('No endpoint test scripts found');
        for (const file of files) {
            const name = /^[\w./-]+\.test\.js$/.test(file) ? file : 'unnamed test';
            let issue;
            try { issue = execute(file); } catch { issue = 'runner error'; }
            if (issue) issues.push(name + ' (' + issue + ')');
        }
    } catch {
        issues.push('Test discovery failed');
    }
    if (issues.length && !dryRun) {
        const delivered = await notify({
            endpoint: 'Offline endpoint tests', stage: 'Morning checks', statusCode: 'FAILED',
            errorMsg: issues.join('\n').slice(0, 1000),
            params: { scripts: count, issues: issues.length, reproduce: 'npm test' }
        }).catch(() => false);
        if (!delivered) throw Error('Discord delivery failed');
    }
    return { count, issues };
}

if (require.main === module) {
    const dryRun = process.argv.includes('--dry-run');
    run({ dryRun }).then(({ count, issues }) => {
        console.log(count + ' test scripts checked, ' + issues.length + ' issues.');
        for (const issue of issues) console.error(issue);
        process.exitCode = issues.length ? 1 : 0;
    }).catch(() => {
        console.error('Morning checks failed and Discord delivery could not be confirmed.');
        process.exitCode = 2;
    });
}

module.exports = { discover, run };
