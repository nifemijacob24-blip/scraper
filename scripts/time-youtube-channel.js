// Live, metered proxy traffic only. No managed calls, database writes or alerts.
// node scripts/time-youtube-channel.js shorts YouTube newest 2
require('dotenv').config({ quiet: true });
const { performance } = require('node:perf_hooks');
const { parseTarget } = require('../src/scrapers/youtube');
const { parseVideoUrl } = require('../src/scrapers/youtube-video');
const { decodeCursor } = require('../src/services/youtube-cursor');
const routes = {
    comments: require('../src/services/youtube-video-comments').createCommentsLookup,
    search: require('../src/services/youtube-search').createSearchLookup,
    transcript: require('../src/services/youtube-transcript').createTranscriptLookup,
    video: require('../src/services/youtube-video').createVideoLookup,
    details: require('../src/services/youtube-channel').createChannelLookup,
    videos: require('../src/services/youtube-channel-videos').createVideosLookup,
    playlists: require('../src/services/youtube-channel-playlists').createPlaylistsLookup,
    lives: require('../src/services/youtube-channel-lives').createLivesLookup,
    posts: require('../src/services/youtube-channel-community-posts').createCommunityPostsLookup,
    shorts: require('../src/services/youtube-channel-shorts').createShortsLookup
};

async function main() {
    const [feed, input, sort, pages = '1'] = process.argv.slice(2);
    const target = feed === 'comments' ? require('../src/youtube/video-comments').commentTarget(input, sort) :
        feed === 'search' ? require('../src/youtube/search').searchTarget({ query: input, sortBy: sort }) : ['video', 'transcript'].includes(feed) ? parseVideoUrl(input) : parseTarget({ q: input });
    if (!Object.hasOwn(routes, feed) || !target || target.kind === 'url' || !['1', '2'].includes(pages)) {
        throw Error('Invalid arguments');
    }
    if (feed === 'transcript') {
        target.language = require('../src/scrapers/youtube-transcript').captionLanguage(sort);
        if (target.language === null) throw Error('Invalid language');
    } else if (feed === 'video') {
        target.language = sort || 'en';
        if (!/^[a-z]{2}$/.test(target.language)) throw Error('Invalid language');
    } else if (feed !== 'details') target[feed] = true;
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
                const entries = feed === 'search' ? result.videos : result[feed];
                console.log({ name, feed, sort: target.sort, page, ms, count: entries?.length ?? 1,
                    firstId: entries?.[0]?.id ?? result.videoId ?? result.channelId ?? result.id, more: !!result.continuationToken });
                if (feed === 'comments') console.log({ authors: entries.filter(c => c.author.channelId).length,
                    likes: entries.filter(c => c.engagement.likes != null).length, replyTokens: entries.filter(c => c.repliesContinuationToken).length });
                if (feed === 'search') console.log({ channels: result.channels.length, shorts: result.shorts.length, playlists: result.playlists.length, lives: result.lives.length });
                if (feed === 'transcript') console.log({ language: result.language, start: entries[0].startMs, end: entries.at(-1).endMs });
                if (feed === 'video') console.log({ type: result.type, language: target.language,
                    channel: result.channel.id, duration: result.durationFormatted, views: result.viewCountInt,
                    likes: result.likeCountInt, comments: result.commentCountInt, recommendations: result.watchNextVideos.length });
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
