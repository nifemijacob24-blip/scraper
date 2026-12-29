const test = require('node:test');
const assert = require('node:assert/strict');
const { check, property } = require('./zillow-checks');
const { targetFor } = require('../zillow/routes');
const { normalize } = require('../scrapers/zillow');

check('search');

test('GET /v1/zillow/search does not silently replay the first page', () => {
    const location = 'Austin, TX';
    for (const page of ['0', '-1', '1x', '2', ['1']]) assert.throws(() => targetFor('search', { location, page }));
    for (const value of [[], ' ', 'a'.repeat(201)]) assert.throws(() => targetFor('search', { location: value }));
    assert.deepEqual(targetFor('search', { location, page: '1' }), { location, page: 1 });
});

test('GET /v1/zillow/search checks listing identity, location, cardinality and photos', () => {
    const target = targetFor('search', { location: 'Austin, TX' });
    const parse = (items, q = target) => normalize('search', { output: { found: true, data: { items } } }, q);
    for (const items of [[property, property], Array(26).fill(property), [{}], [{ ...property, state: 'WA' }],
        [{ ...property, zpid: '9' }], [{ ...property, images: ['https://example.org/key'] }]]) {
        assert.throws(() => parse(items));
    }
    assert.throws(() => parse([property], { location: '90210', page: 1 }));
    const photos = ['https://photos.zillowstatic.com/example.jpg'];
    assert.deepEqual(parse([{ ...property, images: photos }]).data.listings[0].images, photos);
});
