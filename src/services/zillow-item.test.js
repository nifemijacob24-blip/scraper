const test = require('node:test');
const assert = require('node:assert/strict');
const { check, property, zpid, url } = require('./zillow-checks');
const { targetFor } = require('../zillow/routes');
const { normalize } = require('../scrapers/zillow');

check('item');

test('GET /v1/zillow/item canonicalizes trusted links and validates both inputs', () => {
    assert.deepEqual(targetFor('item', { url: url + '?ref=123#hash', zpid }), { url, zpid });
    assert.equal(targetFor('item', { zpid }).url, 'https://www.zillow.com/homedetails/property/' + zpid + '_zpid/');
    for (const input of [{ zpid: '0' }, { zpid: '1x' }, { zpid: [zpid] }, { url: [url] }, { url, zpid: '12' },
        { url: url.replace('zillow.com', 'zillow.com.example.org') }, { url: url.replace('www.', 'test@www.') },
        { url: url.replace('Example-St', 'Example%2fSt') }, { url: 'https://www.zillow.com/austin-tx/' }]) {
        assert.throws(() => targetFor('item', input));
    }
});

test('GET /v1/zillow/item rejects incomplete or unrelated properties and strips nested provider metadata', () => {
    const parse = items => normalize('item', { output: { found: true, data: { items } } }, { zpid });
    for (const items of [[], [property, property], [{ zpid, url }], [{ ...property, zpid: '9', url: url.replace(zpid, '9') }],
        [{ ...property, latitude: 92 }], [{ ...property, url: url.replace(zpid, '9') }]]) assert.throws(() => parse(items));
    const photo = 'https://photos.zillowstatic.com/example.jpg';
    assert.deepEqual(parse([{ ...property, images: [{ url: photo, secret: 'hidden' }] }]).data.images, [{ url: photo }]);
});
