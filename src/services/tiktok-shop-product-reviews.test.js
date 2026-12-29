const test = require('node:test');
const assert = require('node:assert/strict');
const { checks, id, url } = require('./tiktok-shop-checks');
const { shopTarget } = require('../tiktok/shop');
const { normalize } = require('../scrapers/tiktok-shop');

const row = { product_id: id, review_id: '123', review_rating: 5, review_time: '1700000000000' };
const sample = { success: true, product_reviews: [row], total_reviews: '2', has_more: true };
checks('reviews', { product_id: id }, sample, [{ product_id: 'bad' }, { url, product_id: id + '1' }, { url, page: '2x' }]);

test('reviews accept URL or ID, check product identity and reject repeated rows', () => {
    const target = shopTarget('reviews', { url, page: '2' });
    assert.equal(target.id, id);
    assert.equal(target.page, 2);
    assert.equal(normalize('reviews', sample, target).data.reviews[0].timestamp, 1700000000000);
    assert.throws(() => normalize('reviews', sample, { ...target, id: '1' }));
    assert.throws(() => normalize('reviews', { ...sample, product_reviews: [row, row] }, target));
    assert.equal(normalize('reviews', { ...sample, product_reviews: [], has_more: false }, target).data.reviews.length, 0);
});
