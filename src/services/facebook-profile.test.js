const test = require('node:test');
const assert = require('node:assert/strict');
const { checks, url, documentOf } = require('./facebook-profile-checks');
const { parseProfile, normalize } = require('../scrapers/facebook-profile');
const user = { id: '123', url, name: 'Example', profilePicLarge: { uri: 'photo' } };
checks('profile', { handle: '@example' }, { ...user, success: true, followerCount: 52 }, [{ url, cursor: 'no' }]);

test('profile verifies identity, separates likes from followers and omits absent contact details', () => {
    const html = '<head><meta name="description" content="Example. 1,321 likes · 0 talking about this"></head>' +
        documentOf({ data: { user: { profile_header_renderer: { user } } } });
    const raw = parseProfile(html, { url });
    const { data } = normalize(raw, { url }, true);
    assert.equal(data.likes, 1321);
    assert.equal(data.followers, null);
    assert.equal(data.talking_about, 0);
    assert.equal(data.images.profile_pic, 'photo');
    assert.ok(!data.contact);
    assert.throws(() => parseProfile(html, { url: url + 'other' }));
    assert.throws(() => normalize({ ...raw, isPrivate: true }, { url }, true), { statusCode: 404 });
    assert.throws(() => normalize({ ...user, success: true }, { url }));
});
