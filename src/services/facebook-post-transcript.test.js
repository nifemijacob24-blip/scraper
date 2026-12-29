const test = require('node:test');
const assert = require('node:assert/strict');
const { checks, documentOf, options, charge } = require('./facebook-profile-checks');
const { captionLink, captionText } = require('../scrapers/facebook-post-transcript');
const { transcriptTarget } = require('../facebook/profile');
const { createLookup } = require('./facebook-profile');
const url = 'https://www.facebook.com/reel/123';
const sample = { success: true, transcript: 'Hello' };
checks('postTranscript', { url }, sample, [{ url: url + 'invalid' }]);

test('only use caption tracks belonging to the requested video on the allowed CDN', () => {
    const link = 'https://video.xx.fbcdn.net/demo.srt';
    const media = { id: '123', captions_url: link };
    const html = documentOf({ data: { video: { id: '123', creation_story: {
        short_form_video_context: { playback_video: media } } } } });
    assert.equal(captionLink(html, '123'), link);
    assert.throws(() => captionLink(html, '345'));
    assert.throws(() => captionLink(html.replace('fbcdn.net', 'fbcdn.net.invalid'), '123'));
    assert.equal(captionText('1\r\n00:00:01,000 --> 00:00:03,000\r\n<i>One &amp; two</i>\r\n\r\n2\r\n00:00:03,000 --> 00:00:05,000\r\nThree'), 'One & two\nThree');
    assert.equal(captionText('Log in'), '');
});

test('transcript cache stays opt-in, isolated, free on hits and does not store provider hits', async t => {
    const calls = [];
    t.mock.method(require('axios'), 'get', async (_, { params }) => {
        calls.push(params);
        return { data: { ...sample, cached: calls.length === 4 } };
    });
    const lookup = createLookup('postTranscript', options);
    const q = transcriptTarget({ url, cache_max_age: '1d' });
    await lookup(q, charge, 1);
    const hit = await lookup(q, assert.fail, 1);
    assert.equal(hit.credits_charged, 0);
    assert.equal(hit.data.cached, true);
    await lookup(transcriptTarget({ url }), charge, 1);
    await lookup(transcriptTarget({ url }), charge, 1);
    const other = transcriptTarget({ url: url + '4', cache_max_age: '3d' });
    await lookup(other, assert.fail, 1);
    await lookup(other, charge, 1);
    assert.equal(calls.length, 5);
    assert.deepEqual(calls[0], { url, cache_max_age: '1d' });
    assert.deepEqual(calls[1], { url });
});
