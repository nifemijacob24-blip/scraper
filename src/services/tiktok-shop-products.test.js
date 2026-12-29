const test = require('node:test');
const assert = require('node:assert/strict');
const { checks, store, listing, options, charge } = require('./tiktok-shop-checks');
const { shopTarget } = require('../tiktok/shop');
const { normalize } = require('../scrapers/tiktok-shop');

const { createShopLookup } = require('./tiktok-shop');
const sample = { success: true, shopInfo: { seller_id: store.split('/').pop(), shop_name: 'Store' },
    products: [listing], has_more: true, cursor: 'next+/=' };
checks('products', { url: store }, sample, [{ url: store, cursor: ' ' }, { url: store, sort_by: 'wrong' }, { url: store, page: '1' }]);

test('catalog forwards opaque cursors and validates store identity and progress', async () => {
    const first = shopTarget('products', { url: store, sort_by: 'NEW_RELEASES' });
    const next = { ...first, cursor: sample.cursor };
    assert.throws(() => normalize('products', sample, next));
    assert.throws(() => normalize('products', sample, { ...first, id: '1' }));
    const lookup = createShopLookup('products', { ...options, fetchPage: async q => {
        if (!q.cursor) return sample;
        assert.equal(q.cursor, sample.cursor);
        assert.equal(q.sort_by, 'new_releases');
        return { ...sample, products: [{ ...listing, product_id: '123' }], cursor: null, has_more: false };
    } });
    const a = await lookup(first, charge, 1);
    const b = await lookup(next, charge, 1);
    assert.notEqual(a.data.products[0].product_id, b.data.products[0].product_id);
    assert.equal(b.data.cursor, null);
});
