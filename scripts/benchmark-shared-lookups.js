// Offline two-minute mixed workload. No network requests or live customer data.
require('dotenv').config({ quiet: true });
const { setTimeout: delay } = require('node:timers/promises');
const { createLookup, capacity, queues } = require('../src/services/instagram-basic-profile');
const { ProfileBusyError } = require('../src/services/instagram-capacity');
const { extractDocument } = require('../src/scrapers/instagram-basic-browser');
const { createShortsLookup } = require('../src/services/youtube-channel-shorts');
const { parseTarget } = require('../src/scrapers/youtube');
const { firstPage } = require('../src/scrapers/youtube-channel-shorts');

const rpm = Number(process.argv[2] || 150);
if (!Number.isInteger(rpm) || rpm < 1 || rpm > 600) throw Error('Expected 1 to 600 requests per minute');
const filler = 'x'.repeat(810000);
const cards = Array.from({ length: 48 }, (_, i) => ({ richItemRenderer: { content: { shortsLockupViewModel: {
    entityId: 'shorts-shelf-item-' + String(i).padStart(11, '0'),
    overlayMetadata: { primaryText: { content: 'Sample' }, secondaryText: { content: '12K views' } },
    thumbnail: { sources: [{ url: 'https://i.ytimg.com/vi/example.jpg' }] }
} } } }));
const tabRenderer = { selected: true, title: 'Shorts', content: { richGridRenderer: { contents: cards } } };
const unexpected = () => { throw Error('Unexpected provider'); };
const profile = createLookup(unexpected, unexpected, unexpected, {
    queues, primary: 'primary', backup: 'backup', readPage: async (id, handle, proxy) => {
        await delay(5000);
        if (Number(id) % 10 === 0 && proxy === 'primary') throw Error('Simulated outage');
        const user = { pk: id, username: handle, full_name: 'Example', is_private: false,
            profile_pic_url: 'https://example.org/photo', follower_count: 8, following_count: 2, media_count: 4 };
        const json = JSON.stringify({ __bbox: { result: { data: { xig_user_by_username: user } } } });
        return extractDocument('<script type="application/json">"' + filler + '"</script><script type="application/json">' +
            json + '</script>', id, handle);
    }
});
const shorts = createShortsLookup({
    env: { PROXY_URL: 'primary', RAYOBYTE_PROXY_URL: 'backup' }, notify: () => {}, fallback: unexpected,
    read: async (target, proxy) => {
        await delay(3000);
        if (target.value.endsWith('5') && proxy === 'primary') throw Error('Simulated outage');
        const metadata = { channelMetadataRenderer: { externalId: 'UC' + 'A'.repeat(22),
            vanityChannelUrl: 'https://www.youtube.com' + target.path } };
        const contents = { twoColumnBrowseResultsRenderer: { tabs: [{ tabRenderer }] } };
        return firstPage('<script>var ytInitialData = ' + JSON.stringify({ metadata, contents, filler }) + ';</script>', target);
    }
});
const charge = async () => { await delay(100); return 9; };
const latencies = [];
let rejected = 0, secondMinute = 0;
const start = performance.now();
const cpuStart = process.cpuUsage();
async function send(i) {
    const scheduled = start + i * 60000 / rpm;
    await delay(Math.max(0, scheduled - performance.now()));
    const handle = 'fixture' + i;
    try {
        if (i % 2) await shorts({ ...parseTarget({ handle }), sort: 'newest', shorts: true },
            undefined, { id: i, credits: 10 }, charge);
        else await profile(String(i + 10), undefined, handle, charge);
        const end = performance.now();
        if (end >= start + 60000 && end < start + 120000) secondMinute++;
        latencies.push(end - scheduled);
    } catch (error) {
        if (!(error instanceof ProfileBusyError)) throw error;
        rejected++;
    }
}
Promise.all(Array.from({ length: 2 * rpm }, (_, i) => send(i))).then(() => {
    latencies.sort((a, b) => a - b);
    const elapsed = performance.now() - start;
    const cpu = process.cpuUsage(cpuStart);
    console.log({ simulated: true, capacity, offeredPerMinute: rpm, success: latencies.length, rejected,
        averageCpuCores: Number(((cpu.user + cpu.system) / (elapsed * 1000)).toFixed(2)),
        peakRssMiB: Math.round(process.resourceUsage().maxRSS / 1024),
        completedInSecondMinute: secondMinute, p95Ms: Math.round(latencies[Math.ceil(latencies.length * 0.95) - 1]),
        elapsedMsIncludingDrain: Math.round(elapsed) });
});
