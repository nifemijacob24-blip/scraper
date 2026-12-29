const test = require('node:test');
const assert = require('node:assert/strict');
const { createTranscriptLookup, downloadVideo } = require('./instagram-transcript');
const { ProfileBusyError } = require('./instagram-capacity');
const { universalCacheMiddleware } = require('../../cacheMiddleware');

const shortcode = 'AbC_123';
const id = '3597267389859272809';
const params = { shortcode, cache_max_age: '1d' };
function embed(overrides = {}) {
    const media = { shortcode, id, is_video: true, video_duration: 30,
        video_url: 'https://media.cdninstagram.com/video.mp4', display_url: 'https://example.org/image',
        owner: { username: 'test' }, edge_media_to_caption: { edges: [{ node: { text: 'Description' } }] },
        ...overrides };
    const contextJSON = JSON.stringify({ context: { shortcode, copyright_blocked: false },
        gql_data: { shortcode_media: media } });
    const body = { require: [['PolarisEmbedSimple', 'init', [], [{ contextJSON }]]] };
    return '<script>s.handle(' + JSON.stringify(body) + ');requireLazy()</script>';
}
const options = { primary: 'two', backup: 'one', backupName: 'Rayobyte',
    read: async () => embed(), download: async () => Buffer.from('video'),
    transcribe: async () => ' Spoken words ', notify: assert.fail, fallback: assert.fail };

test('speech only, free shared requests, opt-in caching and fresh lookups', async () => {
    let calls = 0, cost = 0;
    const lookup = createTranscriptLookup({ ...options, transcribe: async buffer => {
        assert.equal(buffer.toString(), 'video');
        calls++;
        return ' Spoken words ';
    } });
    const run = query => lookup(query, n => { cost += n; });
    const [first, second] = await Promise.all([run(params), run(params)]);
    assert.deepEqual(first.data, { shortcode, transcripts: [{ id, type: 'video', transcript: 'Spoken words' }] });
    assert.equal(second.credits_charged, 0);
    assert.equal((await run(params)).credits_charged, 0);
    await run({ shortcode });
    await run({ shortcode });
    assert.equal(cost, 3);
    assert.equal(calls, 3);
    const res = { set: (k, v) => assert.deepEqual([k, v], ['Cache-Control', 'private, no-store']) };
    assert.equal(universalCacheMiddleware({ path: '/instagram/transcript' }, res, () => true), true);
});

test('video download retries the backup, speech failure triggers managed fallback once', async () => {
    const stages = [];
    const lookup = createTranscriptLookup({ ...options,
        download: async (_, proxy) => {
            stages.push(proxy);
            if (proxy === 'one') throw Error('private URL');
            return Buffer.from('video');
        },
        transcribe: async () => { throw Error('secret'); },
        notify: event => {
            assert.ok(event.transcript);
            assert.doesNotMatch(JSON.stringify(event), /private URL|secret/);
            stages.push(event.stage);
        },
        fallback: async () => {
            stages.push('managed');
            return { credits_charged: 2, transcripts: [{ id, text: 'Recovered' }] };
        }
    });
    const result = await lookup(params, n => stages.push(n));
    assert.equal(result.data.transcripts[0].transcript, 'Recovered');
    assert.deepEqual(stages, ['one', 'Rayobyte', 'two', 'Whisper', 'managed', 1]);
});

test('missing, duplicate, mismatched and silent results never debit or populate cache', async () => {
    let calls = 0;
    const lookup = createTranscriptLookup({ ...options, transcribe: async () => null, notify: () => {},
        fallback: async () => ({ transcripts: [[], [{ id, text: ' ' }], [{ id: '1', text: 'wrong' }],
            [{ id, text: '[Music]' }], [{ id, text: 'a' }, { id, text: 'b' }]][calls++] }) });
    for (let i = 0; i < 5; i++) await assert.rejects(lookup(params, assert.fail), /transcript/);
    assert.equal(calls, 5);
});

test('managed provider handles missing speech configuration and preserves carousel IDs', async t => {
    const old = process.env.SCRAPE_CREATORS_API_KEY;
    process.env.SCRAPE_CREATORS_API_KEY = 'fixture';
    t.after(() => {
        if (old === undefined) delete process.env.SCRAPE_CREATORS_API_KEY;
        else process.env.SCRAPE_CREATORS_API_KEY = old;
    });
    const ages = [];
    t.mock.method(global, 'fetch', async url => {
        assert.equal(url.pathname, '/v2/instagram/media/transcript');
        ages.push(url.searchParams.get('cache_max_age'));
        return { ok: true, json: async () => ({ success: true, cached: true, credits_remaining: 999,
            transcripts: [{ id, text: 'a' }, { id: '234', text: 'b' }] }) };
    });
    const lookup = createTranscriptLookup({ transcribe: null, read: assert.fail });
    for (const query of [{ shortcode }, params, params]) {
        const result = await lookup(query, assert.fail);
        assert.equal(result.credits_charged, 0);
        assert.equal(result.credits_remaining, undefined);
        assert.equal(result.data.transcripts.length, 2);
    }
    assert.deepEqual(ages, [null, '1d', '1d']);
});

test('carousel fallback must cover every video exactly once', async () => {
    const edges = [id, '123'].map(value => ({ node: { id: value, is_video: true,
        display_url: 'https://example.org/image', video_url: 'https://example.org/video' } }));
    const transcripts = [{ id, text: 'first' }];
    const lookup = createTranscriptLookup({ ...options, read: async () => embed({ is_video: false,
        edge_sidecar_to_children: { edges } }), download: assert.fail, fallback: async () => ({ transcripts }) });
    await assert.rejects(lookup(params, assert.fail), /Missing transcript/);
    transcripts.push({ id: '123', text: 'second' });
    const result = await lookup(params, cost => assert.equal(cost, 1));
    assert.equal(result.data.transcripts.length, 2);
});

test('images, overload and unsafe media URLs do not start paid transcription', async () => {
    const image = createTranscriptLookup({ ...options, read: async () => embed({ is_video: false }),
        download: assert.fail, transcribe: assert.fail });
    await assert.rejects(image(params, assert.fail), { statusCode: 422 });
    const busy = createTranscriptLookup({ ...options, runLookup: async () => { throw new ProfileBusyError(); } });
    await assert.rejects(busy(params, assert.fail), ProfileBusyError);
    for (const url of ['https://cdninstagram.com.example/a', 'http://a.fbcdn.net/a', 'https://localhost/a']) {
        await assert.rejects(downloadVideo(url), /Invalid media URL/);
    }
});
