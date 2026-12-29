const test = require('node:test');
const assert = require('node:assert/strict');
const { checks, listing } = require('./tiktok-shop-checks');
const { shopTarget } = require('../tiktok/shop');
const { normalize } = require('../scrapers/tiktok-shop');

const sample = { success: true, query: 'shoes', total_products: 1, products: [listing] };
checks('search', { query: 'shoes' }, sample, [{ query: ' ' }, { query: 'shoes', page: '0' }, { query: 'shoes', cursor: 'x' }]);

test('search accepts distinct pages, validates query and removes provider metadata', () => {
    const target = shopTarget('search', { query: ' shoes ' });
    assert.equal(target.page, 1);
    assert.equal(target.region, 'US');
    assert.throws(() => normalize('search', { ...sample, query: 'other' }, target));
    assert.throws(() => normalize('search', { ...sample, page: 2 }, target));
    const result = normalize('search', { ...sample, products: [{ ...listing, debug: 'secret' }] }, target);
    assert.deepEqual(result.data.products, [listing]);
    assert.equal(normalize('search', { ...sample, total_products: 0, products: [] }, target).data.total_products, 0);
});
