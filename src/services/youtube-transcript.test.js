const test = require('node:test');
const assert = require('node:assert/strict');
const { once } = require('node:events');
const axios = require('axios');
const express = require('express');
const { transcriptDetails } = require('../youtube/video');
const { parseVideoUrl } = require('../scrapers/youtube-video');
const { createTranscriptLookup } = require('./youtube-transcript');
const { ProfileBusyError } = require('./instagram-capacity');
const { publicApiErrors } = require('../utils/public-api-errors');
const { universalCacheMiddleware } = require('../../cacheMiddleware');

const id = 'jNQXAC9IVRw';
const target = { ...parseVideoUrl('https://youtu.be/' + id), language: 'en' };
const raw = { videoId: id, type: 'video', language: 'English',
    transcript: [{ text: 'Welcome', startMs: '100', endMs: '200' }] };
const env = { PROXY_URL: 'primary', RAYOBYTE_PROXY_URL: 'backup', SCRAPE_CREATORS_API_KEY: 'fixture' };
const user = { id: 'one', credits: 201 };
const charge = (account, amount) => account.credits - amount;
const fixture = options => createTranscriptLookup({ env, read: async () => raw, fallback: assert.fail, notify: () => {}, ...options });

test('transcript cooldowns pause failing providers and leave the backup active', async () => {
    const calls = [];
    let clock = 1;
    const lookup = fixture({ now: () => clock, read: async (_, proxy) => {
        calls.push(proxy);
        if (proxy === 'primary') throw Error('secret');
        return raw;
    } });
    for (let i = 0; i < 4; i++) await lookup(target, undefined, user, charge);
    assert.deepEqual(calls, ['primary', 'backup', 'primary', 'backup', 'primary', 'backup', 'backup']);
    clock += 300000;
    await lookup(target, undefined, user, charge);
    assert.equal(calls.at(-2), 'primary');
});

test('GET /v1/youtube/transcript handles validation, low balance, queue, thresholds, sanitized HTTP and logs', async t => {
    const app = express(), logs = [], depletion = [];
    let attempts = 0;
    const lookup = fixture({ env: { PROXY_URL: 'primary' }, read: async input => {
        attempts++;
        if (input.language === 'it') throw Object.assign(Error('missing'), { statusCode: 404 });
        if (input.language === 'es') throw new ProfileBusyError();
        if (input.language === 'de') throw Object.assign(Error('secret https://private.test'), { response: { status: 403 } });
        if (input.language === 'fr') throw Object.assign(Error('private'), { code: 'ETIMEDOUT' });
        return raw;
    } });
    app.use('/v1', publicApiErrors, universalCacheMiddleware);
    app.get('/v1/youtube/transcript', (req, res, next) => {
        req.user = { id: 'one', credits: Number(req.get('balance')) }; next();
    }, transcriptDetails({ lookup, chargeProfile: charge, logApiRequest: async (_, ...args) => logs.push(args),
        sequenzy: { trackCreditDepletion: (_, value) => depletion.push(value) } }));
    const server = app.listen(0, '127.0.0.1');
    t.after(() => server.close());
    await once(server, 'listening');
    async function send(query, status, credits = 201) {
        const res = await fetch('http://127.0.0.1:' + server.address().port + '/v1/youtube/transcript?' + query,
            { headers: { balance: String(credits) } });
        const body = await res.json();
        assert.equal(res.status, status);
        assert.equal(res.headers.get('cache-control'), 'private, no-store');
        if (status === 503) assert.equal(res.headers.get('retry-after'), '5');
        if (status !== 200) {
            assert.equal(body.credits_charged, 0);
            assert.doesNotMatch(body.error, /secret|https|private|ScrapeCreators/);
        }
        return body;
    }
    const query = 'url=' + encodeURIComponent('https://youtu.be/' + id + '?si=secret');
    for (const q of ['', 'url=no', query + '&language=invalid', query + '&cache_max_age=6d']) await send(q, 400);
    await send(query, 403, 0);
    assert.equal(attempts, 0);
    await send(query + '&cache_max_age=1d', 200);
    assert.equal((await send(query + '&cache_max_age=1d', 200, 12)).credits_remaining, 12);
    assert.deepEqual(depletion, [200]);
    await send(query + '&language=es', 503);
    await send(query + '&language=de', 502);
    await send(query + '&language=fr', 504);
    await send(query + '&language=it', 404);
    assert.equal(logs.length, 11);
    assert.doesNotMatch(JSON.stringify(logs), /secret/);
});

const { readTranscript, normalizeTranscript, captionLanguage } = require('../scrapers/youtube-transcript');

test('public caption tracks use matching video, language and host and keep timings', async t => {
    const baseUrl = 'https://www.youtube.com/api/timedtext?v=' + id + '&lang=en-US';
    const tracks = [{ languageCode: 'fr' }, { languageCode: 'en-US', baseUrl }];
    const player = { playabilityStatus: { status: 'OK' }, videoDetails: { videoId: id },
        captions: { playerCaptionsTracklistRenderer: { captionTracks: tracks } } };
    let reads = 0;
    t.mock.method(axios, 'get', async (url, options) => {
        assert.equal(options.maxRedirects, 0);
        if (url.startsWith(target.url)) return { headers: { 'content-type': 'text/html' },
            data: 'var ytInitialPlayerResponse = ' + JSON.stringify(player) + ';' };
        reads++;
        assert.equal(url, baseUrl + '&fmt=json3');
        return { data: { events: [{ id: 1 }, { tStartMs: 3601000, dDurationMs: 1200,
            segs: [{ utf8: 'Hello' }, { utf8: ' there' }] }] } };
    });
    const get = language => readTranscript({ ...target, language }, 'http://localhost:8080');
    const result = normalizeTranscript(await get('en'), target, false);
    assert.equal(result.transcript_only_text, 'Hello there');
    assert.equal(result.transcript[0].startTimeText, '1:00:01');
    assert.equal(result.transcript[0].endMs, '3602200');
    assert.equal(captionLanguage('en-us'), 'en-US');
    await assert.rejects(get('en-GB'), { statusCode: 404 });
    for (const bad of [baseUrl.replace('www.youtube.com', 'example.org'), baseUrl.replace(id, 'AAAAAAAAAAA')]) {
        tracks[1].baseUrl = bad;
        await assert.rejects(get('en-US'));
    }
    assert.equal(reads, 1);
});

test('reject partial captions and mismatched IDs, then use a free managed hit and safe alerts', async t => {
    const calls = [], alerts = [];
    t.mock.method(axios, 'get', async (url, { params }) => {
        calls.push('managed');
        assert.equal(url, 'https://api.scrapecreators.com/v1/youtube/video/transcript');
        assert.deepEqual(params, { url: target.url, language: 'en', cache_max_age: '1d' });
        return { data: { ...raw, success: true, cached: true, credits_remaining: 12345, debug: 'secret' } };
    });
    const lookup = createTranscriptLookup({ env, notify: event => alerts.push(event), read: async (_, proxy) => {
        calls.push(proxy);
        return proxy === 'primary' ? { ...raw, transcript: [] } : { ...raw, videoId: 'AAAAAAAAAAA' };
    } });
    const result = await lookup(target, '1d', user, assert.fail);
    assert.equal(result.credits_remaining, 201);
    assert.equal(result.credits_charged, 0);
    assert.deepEqual(calls, ['primary', 'backup', 'managed']);
    assert.deepEqual(alerts.map(a => a.stage), ['Decodo', 'Rayobyte']);
    assert.ok(alerts.every(a => a.transcript));
    assert.doesNotMatch(JSON.stringify({ result, alerts }), /secret|12345/);
    assert.throws(() => normalizeTranscript({ ...raw, transcript: [{ text: 'x', startMs: 100, endMs: 50 }] }, target));
    assert.throws(() => normalizeTranscript({ ...raw, success: true, transcript: null }, target, true), { statusCode: 404 });
});

test('fresh transcript duplicates share one charge, cache isolates languages and failed debits', async () => {
    let reads = 0, charges = 0;
    const lookup = fixture({ read: async () => { reads++; return raw; } });
    const get = (language, age) => lookup({ ...target, language }, age, user, () => { charges++; return 200; });
    const results = await Promise.all([get(), get()]);
    assert.deepEqual(results.map(r => r.credits_charged), [1, 0]);
    await get();
    await assert.rejects(lookup(target, '1d', user, async () => { throw Object.assign(Error(), { statusCode: 403 }); }));
    await get('en', '1d');
    await get('en', '1d');
    await get('fr', '1d');
    assert.equal(reads, 5);
    assert.equal(charges, 4);
});

test('automatic selection and Shorts preserve a fresh managed result after both proxies fail', async () => {
    const events = [];
    const lookup = fixture({ read: async () => { throw Error('private'); },
        notify: event => events.push(event.stage),
        fallback: async (input, age) => {
            assert.equal(input.language, undefined);
            assert.equal(age, undefined);
            return { ...raw, success: true, type: 'short', credits_remaining: 999 };
        } });
    const result = await lookup(parseVideoUrl('https://youtube.com/shorts/' + id), undefined, user, charge);
    assert.equal(result.url, 'https://www.youtube.com/shorts/' + id);
    assert.equal(result.credits_remaining, 200);
    assert.equal(result.credits_charged, 1);
    assert.deepEqual(events, ['Decodo', 'Rayobyte']);
});

const panelId = 'PAmodern_transcript_view';
function panelHtml(update, player = { playabilityStatus: { status: 'LOGIN_REQUIRED' } }) {
    const action = { globalConfiguration: { params: 'public-panel' } };
    const identifier = { tag: panelId };
    const command = update ? { updateEngagementPanelContentCommand: { ...action, contentSourcePanelIdentifier: identifier } } :
        { showEngagementPanelEndpoint: { ...action, identifier } };
    const buttonRenderer = { text: { runs: [{ text: 'Show transcript' }] }, command };
    const data = { currentVideoEndpoint: { watchEndpoint: { videoId: id } },
        engagementPanels: [{ videoDescriptionTranscriptSectionRenderer: { primaryButton: { buttonRenderer } } }] };
    return '"INNERTUBE_CLIENT_VERSION":"2.0"; var ytInitialPlayerResponse = ' + JSON.stringify(player) +
        '; var ytInitialData = ' + JSON.stringify(data) + ';';
}

function publicPanel() {
    const contents = [], sections = [];
    for (const [i, simpleText] of ['This is the story that you and I know about', 'what we have here.', null].entries()) {
        const index = i * 2;
        const sectionId = 'chapter' + i;
        const header = { macroMarkersPanelItemViewModel: { index } };
        const group = { sectionIdentifier: sectionId, header };
        const timedSyncDataList = [{ videoTimeMs: String(i * 5000) }];
        if (simpleText) {
            const startTimeSeconds = i * 5 + 0.125;
            const contentItems = [{ transcriptSegmentViewModel: { simpleText } }];
            const watchEndpoint = { videoId: id, startTimeSeconds };
            group.contents = [{ macroMarkersPanelItemViewModel: { index: index + 1, panelId,
                item: { timelineItemViewModel: { contentItems } }, onTap: { innertubeCommand: { watchEndpoint } } } }];
            timedSyncDataList.push({ videoTimeMs: String(startTimeSeconds * 1000), endTimeMs: String(i * 5000 + 4250) });
        }
        contents.push({ itemSectionRenderer: group });
        sections.push({ sectionId, timedSyncDataList });
    }
    return { content: { engagementPanelSectionListRenderer: { identifier: { tag: panelId },
        content: { sectionListRenderer: { contents } } } },
        frameworkUpdates: { timedMarkersListSyncEntity: { timedListData: { sections } } } };
}

test('public Show transcript works independently of playback, with both button variants and a silent chapter', async t => {
    let html, requests = 0;
    const env = { PROXY_URL: 'http://localhost:8080' };
    const lookup = createTranscriptLookup({ env, notify: () => {}, fallback: assert.fail });
    t.mock.method(axios, 'get', async url => {
        assert.equal(url, target.url + '&hl=en');
        return { data: html, headers: { 'content-type': 'text/html' } };
    });
    t.mock.method(axios, 'post', async (url, body, options) => {
        requests++;
        assert.equal(url, 'https://www.youtube.com/youtubei/v1/get_panel');
        assert.equal(body.panelId, panelId);
        assert.equal(body.params, 'public-panel');
        assert.equal(options.maxRedirects, 0);
        assert.ok(options.signal);
        return { data: publicPanel() };
    });
    for (const update of [true, false]) {
        html = panelHtml(update);
        const result = await lookup(target, undefined, user, charge);
        assert.equal(result.language, 'English');
        assert.equal(result.credits_charged, 1);
        assert.deepEqual(result.transcript.map(s => [s.startMs, s.endMs]), [['125', '4250'], ['5125', '9250']]);
        assert.equal(result.transcript_only_text, 'This is the story that you and I know about what we have here.');
    }
    for (html of [panelHtml(true).replace(id, 'BBBBBBBBBBB'), panelHtml(true).replace('Show transcript', 'Sign in'),
        panelHtml(true, { videoDetails: { isPrivate: true } }), '<title>Sign in</title>' + panelHtml(true)]) {
        await assert.rejects(readTranscript(target, env.PROXY_URL));
    }
    assert.equal(requests, 2);
});

test('public transcript rejects unsupported language, mismatched video and missing or inconsistent timing', () => {
    const { parsePanel } = require('../scrapers/youtube-transcript-panel');
    for (const language of ['fr', 'en-US']) assert.throws(() => parsePanel(publicPanel(), { ...target, language }));
    assert.throws(() => parsePanel(publicPanel(), { ...target, id: 'BBBBBBBBBBB' }));
    for (const change of [
        (groups, sync) => sync.pop(),
        (groups, sync) => { sync[0].timedSyncDataList[1].videoTimeMs = '750'; },
        (groups, sync) => { sync[1].sectionId = 'different'; },
        groups => { delete groups[0].itemSectionRenderer.contents; },
        groups => { groups[1].itemSectionRenderer.contents[0].macroMarkersPanelItemViewModel.index = 1; }
    ]) {
        const data = publicPanel();
        change(data.content.engagementPanelSectionListRenderer.content.sectionListRenderer.contents,
            data.frameworkUpdates.timedMarkersListSyncEntity.timedListData.sections);
        assert.throws(() => parsePanel(data, target));
    }
});

test('managed response preserves plain text formatting and excludes signed track URLs', () => {
    const result = normalizeTranscript({ ...raw, success: true, transcript_only_text: 'Welcome!',
        captionTracks: [{ languageCode: 'en', baseUrl: 'https://private.test', kind: 'asr' }] }, target, true);
    assert.equal(result.transcript_only_text, 'Welcome!');
    assert.equal(result.captionTracks[0].languageCode, 'en');
    assert.doesNotMatch(JSON.stringify(result), /private|baseUrl/);
});
