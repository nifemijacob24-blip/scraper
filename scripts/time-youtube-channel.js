// Live, metered proxy traffic only. No managed calls, database writes or alerts.
// node scripts/time-youtube-channel.js shorts YouTube newest 2
require('dotenv').config({ quiet: true });
const { performance } = require('node:perf_hooks');
const { parseTarget } = require('../src/scrapers/youtube');
const { decodeCursor } = require('../src/services/youtube-cursor');
const routes = {
    details: require('../src/services/youtube-channel').createChannelLookup,
    videos: require('../src/services/youtube-channel-videos').createVideosLookup,
    playlists: require('../src/services/youtube-channel-playlists').createPlaylistsLookup,
    lives: require('../src/services/youtube-channel-lives').createLivesLookup,
    posts: require('../src/services/youtube-channel-community-posts').createCommunityPostsLookup,
    shorts: require('../src/services/youtube-channel-shorts').createShortsLookup
};

async function main() {
    const [feed, input, sort, pages = '1'] = process.argv.slice(2);
    const target = parseTarget({ q: input });
    if (!Object.hasOwn(routes, feed) || !target || target.kind === 'url' || !['1', '2'].includes(pages)) {
        throw Error('Invalid arguments');
    }
    if (feed !== 'details') target[feed] = true;
    if (feed === 'shorts' || feed === 'videos') {
        const choices = feed === 'shorts' ? ['newest', 'popular'] : ['latest', 'popular', 'oldest'];
        target.sort = sort || choices[0];
        if (!choices.includes(target.sort)) throw Error('Invalid sort');
    }
    for (const [name, setting] of [['Decodo', 'PROXY_URL'], ['Rayobyte', 'RAYOBYTE_PROXY_URL']]) {
        const proxy = process.env[setting];
        if (!proxy) {
            console.log(name, 'skipped, missing proxy');
            process.exitCode = 1;
            continue;
        }
        const lookup = routes[feed]({ env: { [setting]: proxy }, notify: () => {} });
        let cursor;
        for (let page = 1; page <= Number(pages); page++) {
            const start = performance.now();
            try {
                const result = await lookup({ ...target, cursor }, undefined, { id: 'timing', credits: 1 }, async () => 0);
                const ms = Math.round(performance.now() - start);
                const entries = result[feed];
                console.log({ name, feed, sort: target.sort, page, ms, count: entries?.length ?? 1,
                    firstId: entries?.[0]?.id ?? result.channelId, more: !!result.continuationToken });
                if (!result.continuationToken) break;
                cursor = decodeCursor(result.continuationToken, target);
            } catch (error) {
                console.log({ name, feed, page, ms: Math.round(performance.now() - start), failed: error.statusCode || 500 });
                process.exitCode = 1;
                break;
            }
        }
    }
}

main().catch(() => {
    console.error('Supply a channel feed, handle or ID, optional sort and one or two pages.');
    process.exitCode = 1;
});
