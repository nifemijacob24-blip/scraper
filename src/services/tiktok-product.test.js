const test = require('node:test');
const assert = require('node:assert/strict');
const { checks, url, id } = require('./tiktok-shop-checks');
const { shopTarget } = require('../tiktok/shop');
const { normalize } = require('../scrapers/tiktok-shop');

const sample = { success: true, product_info: { product_id: id, status: 0,
    product_base: { title: 'Item', price: { real_price: '5.00', currency: 'USD' } },
    skus: [{ sku_id: id, stock: 0 }] } };
checks('product', { url }, sample, [{ url: 'https://evil.test/shop/pdp/' + id }, { url, page: '1' }]);

test('details validate product and region and preserve zero stock', () => {
    const target = shopTarget('product', { url: url + '?tracking=abc', region: 'us' });
    assert.deepEqual(target, { url, region: 'US', id });
    const { data } = normalize('product', sample, target);
    assert.equal(data.product.status, 0);
    assert.equal(data.product.skus[0].stock, 0);
    assert.equal(data.product.sold_count, null);
    assert.throws(() => normalize('product', sample, { ...target, id: '123' }));
    assert.throws(() => normalize('product', { ...sample, sale_region: 'GB' }, target));
});
