const axios = require('axios');
const { createChannelLookup } = require('./youtube-channel');
const { encodeCursor, expired } = require('./youtube-cursor');
const { readSearch, resultVideo } = require('../scrapers/youtube-search');

function canFallback(target) {
    return target.region === 'US' && target.type === 'all' && !target.duration && !target.includeExtras;
}

async function managedSearch(target, age, key) {
    const { data, status } = await axios.post('https://api.getanyapi.com/v1/run/youtube.search', {
        query: target.query, sortBy: target.sort, ...(target.uploadDate && { uploadDate: target.uploadDate }),
        ...(target.cursor && { cursor: target.cursor.token })
    }, { headers: { Authorization: 'Bearer ' + key }, signal: AbortSignal.timeout(35000),
        maxContentLength: 2 * 1024 * 1024, maxRedirects: 0,
        validateStatus: code => code === 200 || (target.cursor && [400, 422].includes(code)) });
    if (status !== 200) expired();
    return data;
}

function normalize(raw, target, managed) {
    const output = raw?.output;
    if (managed) {
        if (raw?.error || raw?.success === false || typeof output?.found !== 'boolean') throw Error('Invalid search');
        const data = output.data;
        if (!output.found && (data?.videos?.length || data?.nextCursor)) throw Error('Conflicting results');
        if (output.found && !Array.isArray(data?.videos)) throw Error('Missing videos');
        raw = output.found ? { videos: data.videos.map(row => resultVideo(row)), token: data.nextCursor } : { videos: [], token: null };
        if (output.found && !raw.videos.length) throw Error('Missing results');
    }
    if (!Array.isArray(raw?.videos) || raw.token === undefined) throw Error('Invalid page');
    const seen = new Set(target.cursor?.previous || []);
    const items = [];
    const groups = {};
    let received = 0;
    for (const group of ['videos', 'channels', 'playlists', 'shorts', 'lives']) {
        groups[group] = (raw[group] || []).filter(row => {
            if (!row?.id || !row.title?.trim()) throw Error('Invalid item');
            received++;
            if (seen.has(row.id)) return false;
            seen.add(row.id);
            items.push(row);
            return true;
        });
    }
    if (!items.length && (target.cursor || received)) expired();
    return { ...groups, shelves: [], found: !!items.length, continuationToken: encodeCursor(target, managed, raw, items) };
}

function createSearchLookup(options) {
    return createChannelLookup({ read: readSearch, fallback: managedSearch, ...options,
        feed: { search: true, normalize, canFallback } });
}

module.exports = { getSearch: createSearchLookup(), createSearchLookup, canFallback };
