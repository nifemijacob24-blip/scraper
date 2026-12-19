// Offline capacity check. No database, proxy, or paid API calls.
// node scripts/benchmark-instagram-basic.js [requestsPerMinute] [upstreamMs]
const { setTimeout: delay } = require('node:timers/promises');
const { createLookup, capacity } = require('../src/services/instagram-basic-profile');
const { extractDocument } = require('../src/scrapers/instagram-basic-browser');
const { ProfileBusyError } = require('../src/services/instagram-capacity');

const rpm = Number(process.argv[2] || 150);
const upstreamMs = Number(process.argv[3] || 5000);
if (!Number.isInteger(rpm) || rpm < 1 || rpm > 3000 || !Number.isInteger(upstreamMs) || upstreamMs < 1) {
    throw new Error('Use 1 to 3000 requests/minute and a positive latency in milliseconds.');
}

const filler = '<script type="application/json">"' + 'a'.repeat(810000) + '"</script>';
let active = 0, peak = 0, busy = 0;
const latencies = [];
const unexpected = () => { throw new Error('Unexpected fallback'); };

async function readPage(id, handle) {
    peak = Math.max(peak, ++active);
    await delay(upstreamMs);
    const user = { pk: id, username: handle, full_name: 'Offline fixture', is_private: false,
        profile_pic_url: 'https://example.org/photo', follower_count: 80, following_count: 55 };
    const json = JSON.stringify({ __bbox: { result: { data: { xig_user_by_username: user } } } });
    const profile = extractDocument(filler + '<script type="application/json">' + json + '</script>', id, handle);
    active--;
    return profile;
}

const lookup = createLookup(unexpected, unexpected, unexpected, { ...capacity, readPage });
const start = performance.now();
const cpuStart = process.cpuUsage();
async function run(i) {
    const scheduled = start + i * 60000 / rpm;
    await delay(Math.max(0, scheduled - performance.now()));
    try {
        await lookup(String(i + 1), '7d', 'fixture' + i);
        latencies.push(performance.now() - scheduled);
    } catch (error) {
        if (!(error instanceof ProfileBusyError)) throw error;
        busy++;
    }
}

Promise.all(Array.from({ length: rpm }, (_, i) => run(i))).then(() => {
    latencies.sort((a, b) => a - b);
    const elapsed = performance.now() - start;
    const cpu = process.cpuUsage(cpuStart);
    console.log({ simulated: true, capacity, rpm, upstreamMs, success: latencies.length, busy, peak,
        averageCpuCores: Number(((cpu.user + cpu.system) / (1000 * elapsed)).toFixed(2)),
        peakRssMiB: Math.round(process.resourceUsage().maxRSS / 1024),
        p95Ms: latencies.length ? Math.round(latencies[Math.ceil(latencies.length * 0.95) - 1]) : null,
        elapsedMsIncludingDrain: Math.round(elapsed) });
});
