const countries = new Set('US VN TH PH MY ID GB SG ES MX DE IT FR BR JP'.split(' '));

function price(n) {
    if (n == null) return null;
    if (!Number.isFinite(n) || n < 0) throw Error('Invalid price');
    return String(n);
}

function product(p) {
    return {
        product_id: p.productId, title: p.title, image: p.image,
        product_price_info: { currency_symbol: p.currency, sale_price_decimal: price(p.price),
            origin_price_decimal: price(p.originalPrice), discount_format: p.discountPct == null ? null : p.discountPct + '%' },
        rate_info: { score: p.rating, review_count: p.reviewCount }, sold_info: { sold_count: p.soldCount },
        seller_info: { seller_id: p.sellerId, shop_name: p.shopName }, seo_url: { canonical_url: p.url }
    };
}

module.exports = {
    '/v1/tiktok/product': {
        sku: 'tiktok_shop.product', input: t => ({ url: t.url, region: t.region }),
        map: d => ({
            product_info: { product_id: d.productId, product_base: { title: d.title, sold_count: d.soldCount,
                images: d.images?.map(url => ({ url_list: [url] })),
                price: { currency: d.currency, real_price: price(d.price), original_price: price(d.originalPrice) } },
                product_detail_review: { product_rating: d.rating, review_count: d.reviewCount } },
            categories: d.category ? [{ category_name: d.category }] : [],
            shop_info: { seller_id: d.sellerId, shop_name: d.sellerName }
        })
    },
    '/v1/tiktok/shop/product/reviews': {
        sku: 'tiktok_shop.product_reviews',
        input: t => ({ url: t.url || 'https://www.tiktok.com/shop/pdp/' + t.id, region: t.region, page: t.page }),
        map: (d, t) => ({ total_reviews: d.totalReviews, has_more: d.hasMore,
            review_ratings: { overall_score: d.rating },
            product_reviews: d.reviews.map(r => ({ review_id: r.id, product_id: r.productId ?? t.id,
                review_rating: r.rating, review_time: r.createdUtc, review_text: r.text, review_images: r.images,
                reviewer_name: r.reviewerName, is_verified_purchase: r.verifiedPurchase, sku_specification: r.sku })) })
    },
    '/v1/tiktok/shop/products': {
        sku: 'tiktok_shop.shop_products',
        input: t => ({ url: t.url, region: t.region, sortBy: t.sort_by, cursor: t.cursor }),
        map: (d, t) => ({ shopInfo: { seller_id: t.id, shop_name: d.shopName, shop_rating: d.shopRating,
            sold_count: d.soldCount, on_sell_product_count: d.productCount },
            products: d.products.map(product), has_more: d.hasMore, cursor: d.nextCursor })
    },
    '/v1/tiktok/shop/search': {
        sku: 'tiktok_shop.search', eligible: t => t.page === 1 && countries.has(t.region),
        input: t => ({ query: t.query, country: t.region }),
        map: (d, t) => ({ query: t.query, total_products: d.items.length, products: d.items.map(product) })
    }
};
