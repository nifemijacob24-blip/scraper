const axios = require('axios');
const cheerio = require('cheerio');
const { agentFor } = require('../services/instagram-basic-profile');

const origin = 'https://www.google.com';

function searchText({ query, location }) {
    return location ? query + ' in ' + location : query;
}

function dataUrl(html, target) {
    const $ = cheerio.load(html);
    for (const element of $('link[rel="preload"][href]')) {
        const link = new URL($(element).attr('href'), origin);
        if (link.origin !== origin || link.pathname !== '/search' || link.username || link.password ||
            link.searchParams.get('tbm') !== 'map' || link.searchParams.get('q') !== searchText(target)) continue;
        // The public Maps preload carries the batch size. A plain "start"
        // parameter replays the first batch, so request one bounded batch.
        const params = link.searchParams.get('pb');
        if (!params?.includes('!7i20!10b')) continue;
        if (target.limit > 20) link.searchParams.set('pb', params.replace('!7i20!10b', '!7i' + target.limit + '!10b'));
        return link.href;
    }
    throw Error('Missing Maps data link');
}

async function readSearch(target, proxy) {
    const url = origin + '/maps/search/' + encodeURIComponent(searchText(target)) + '?hl=en';
    const config = { httpsAgent: agentFor(proxy), proxy: false, maxRedirects: 0,
        responseType: 'text', maxContentLength: 4 * 1024 * 1024, signal: AbortSignal.timeout(9400) };
    const { data: html } = await axios.get(url, { ...config,
        headers: { Accept: 'text/html', 'Accept-Language': 'en-US' } });
    const { data } = await axios.get(dataUrl(html, target), { ...config,
        headers: { Accept: '*/*', 'Accept-Language': 'en-US', Referer: url } });
    return parseSearch(data, target);
}

function website(value) {
    if (!value || typeof value !== 'string') return null;
    try {
        const link = value.startsWith('/url?') ? new URL(value, origin).searchParams.get('q') : value;
        const url = new URL(link);
        if (['https:', 'http:'].includes(url.protocol) && !url.username && !url.password) return url.href;
    } catch {}
    return null;
}

function parseSearch(source, target) {
    const data = JSON.parse(source.replace(/^\)\]\}'\r?\n/, ''));
    if (data?.[0]?.[0] !== searchText(target)) throw Error('Mismatched Maps search');
    // Lists and a direct place match use separate positions in Maps JSON.
    const rows = Array.isArray(data[64]) ? data[64].map(entry => entry?.[1]) :
        data[0]?.[1]?.length === 1 ? [data[0][1][0]?.[14]] : [];
    if (!rows.length || rows.length > Math.max(20, target.limit)) throw Error('Incomplete Maps search');
    const ids = new Set();
    return rows.slice(0, target.limit).map(place => {
        const id = place?.[78];
        if (typeof id !== 'string' || !id || ids.has(id) || !Array.isArray(place[9])) throw Error('Invalid Maps place');
        ids.add(id);
        return {
            title: place[11], categoryName: place[13]?.[0], address: place[39] || place[2]?.join(', '),
            phoneUnformatted: place[178]?.[0]?.[3], phone: place[178]?.[0]?.[0],
            website: website(place[7]?.[0]), totalScore: place[4]?.[7], reviewsCount: place[4]?.[8],
            location: { lat: place[9][2], lng: place[9][3] }
        };
    });
}

module.exports = { readSearch, dataUrl, parseSearch };
