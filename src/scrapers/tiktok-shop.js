const validId = value => typeof value === 'string' && /^[1-9]\d{0,19}$/.test(value);
const text = value => typeof value === 'string' && value.trim().length > 0;

function count(value) {
    const number = typeof value === 'string' && /^\d+$/.test(value) ? Number(value) : value;
    if (!Number.isSafeInteger(number) || number < 0) throw Error('Invalid count');
    return number;
}

function product(payload, target) {
    const item = payload.product_info;
    const base = item?.product_base;
    const price = base?.price;
    if (item?.product_id !== target.id || !text(base?.title) || !text(price?.currency) ||
        !(price.real_price || price.original_price) ||
        (item.skus != null && (!Array.isArray(item.skus) || item.skus.some(sku => !validId(sku?.sku_id))))) {
        throw Error('Invalid product');
    }
    return {
        url: target.url,
        region: target.region,
        categories: Array.isArray(payload.categories)
            ? payload.categories.map(c => c.category_name)
            : [],
        product: {
            id: item.product_id || "",
            title: base.title || "",
            status: item.status ?? null,
            sold_count: base.sold_count ?? null,
            price: {
                original: price.original_price || null,
                discounted: price.real_price || null,
                currency: price.currency ?? null,
                discount_text: price.discount || null
            },
            images: base.images?.map(img => img.url_list?.[0]).filter(Boolean) || [],
            video_url: base.desc_video?.video_infos?.[0]?.main_url || null,
            rating: {
                score: item.product_detail_review?.product_rating ?? null,
                review_count: item.product_detail_review?.review_count ?? null
            },
            skus: Array.isArray(item.skus) ? item.skus.map(sku => ({
                id: sku.sku_id,
                stock: sku.stock ?? null,
                price: sku.price?.real_price?.price_str ?? (typeof sku.price?.real_price === 'string' ? sku.price.real_price : null),
                properties: Array.isArray(sku.sku_sale_props) ? sku.sku_sale_props.map(prop => ({
                    name: prop.prop_name,
                    value: prop.prop_value
                })) : []
            })) : []
        },
        shop: payload.shop_info ? {
            id: payload.shop_info.seller_id || "",
            name: payload.shop_info.shop_name || "",
            rating: payload.shop_info.shop_rating ?? null,
            sold_count: payload.shop_info.sold_count ?? null,
            followers_count: payload.shop_info.followers_count ?? null,
            url: payload.shop_info.shop_link || ""
        } : null,
        related_videos: Array.isArray(payload.related_videos) ? payload.related_videos.map(video => ({
            id: video.item_id,
            title: video.title,
            url: video.url,
            play_count: video.play_count,
            like_count: video.like_count,
            author_name: video.author_name
        })) : []
    };
}

function reviews(payload, target) {
    const total = count(payload.total_reviews);
    const rows = payload.product_reviews;
    if (!Array.isArray(rows) || typeof payload.has_more !== 'boolean' || total < rows.length ||
        (!rows.length && (payload.has_more || (target.page === 1 && total > 0)))) throw Error('Invalid reviews page');
    const seen = new Set();
    for (const row of rows) {
        if (!validId(row?.review_id) || seen.has(row.review_id) || row.product_id !== target.id ||
            !Number.isInteger(row.review_rating) || row.review_rating < 1 || row.review_rating > 5) throw Error('Invalid review');
        if (row.review_time != null) count(row.review_time);
        seen.add(row.review_id);
    }
    return {
        has_more: !!payload.has_more,
        total_reviews: total,
        summary: payload.review_ratings ? {
            average_score: payload.review_ratings.overall_score ?? null,
            rating_distribution: payload.review_ratings.rating_result || {}
        } : null,
        reviews: rows.map(r => ({
            id: r.review_id || "",
            rating: r.review_rating ?? null,
            timestamp: r.review_time == null ? null : Number(r.review_time),
            text: r.review_text || "",
            images: Array.isArray(r.review_images) ? r.review_images : [],
            author: r.reviewer_name || "Anonymous",
            is_verified_purchase: r.is_verified_purchase ?? null,
            sku: r.sku_specification || ""
        }))
    };
}

function checkProducts(rows) {
    if (!Array.isArray(rows)) throw Error('Missing products');
    const seen = new Set();
    for (const row of rows) {
        if (!validId(row?.product_id) || seen.has(row.product_id) || !text(row.title)) throw Error('Invalid listing');
        seen.add(row.product_id);
    }
}

function products(payload, target) {
    checkProducts(payload.products);
    const shop = payload.shopInfo;
    if (shop?.seller_id !== target.id || !text(shop.shop_name) || (shop.region && shop.region !== target.region) ||
        payload.products.some(row => row.seller_info?.seller_id && row.seller_info.seller_id !== target.id) ||
        typeof payload.has_more !== 'boolean' ||
        (payload.has_more && (!payload.products.length || typeof payload.cursor !== 'string' ||
            !/^[^\s\x00-\x1f\x7f]{1,8192}$/.test(payload.cursor) || payload.cursor === target.cursor)) ||
        (!target.cursor && !payload.products.length && count(shop.on_sell_product_count) !== 0)) {
        throw Error('Invalid store page');
    }
    return {
        url: target.url,
        sort_by: target.sort_by,
        region: target.region,
        shopInfo: {
            seller_id: shop.seller_id || "",
            shop_name: shop.shop_name || "",
            shop_logo: shop.shop_logo || null,
            shop_rating: shop.shop_rating ?? null,
            sold_count: shop.sold_count ?? null,
            format_sold_count: shop.format_sold_count ?? null,
            on_sell_product_count: shop.on_sell_product_count ?? null,
            followers_count: shop.followers_count ?? null,
            review_count: shop.review_count ?? null,
            shop_slogan: shop.shop_slogan || "",
            shop_link: shop.shop_link || target.url
        },
        products: payload.products.map(product => ({
            product_id: product.product_id || "",
            title: product.title || "",
            image: product.image || null,
            price_info: product.product_price_info ? {
                currency_symbol: product.product_price_info.currency_symbol ?? null,
                sale_price: product.product_price_info.sale_price_format || product.product_price_info.sale_price_decimal || null,
                origin_price: product.product_price_info.origin_price_format || product.product_price_info.origin_price_decimal || null,
                discount: product.product_price_info.discount_format || null
            } : null,
            rating: product.rate_info ? {
                score: product.rate_info.score ?? null,
                review_count: product.rate_info.review_count ?? null
            } : null,
            sold: product.sold_info ? {
                count: product.sold_info.sold_count ?? null
            } : null,
            seller: product.seller_info ? {
                seller_id: product.seller_info.seller_id || "",
                shop_name: product.seller_info.shop_name || ""
            } : null,
            seo_url: product.seo_url?.canonical_url || null
        })),
        has_more: !!payload.has_more,
        cursor: payload.has_more ? payload.cursor : null
    };
}

const searchFields = ['product_id', 'title', 'product_description', 'ship_from', 'trust_label', 'product_label',
    'product_label_info', 'search_meta', 'image', 'video', 'category_breadcrumb', 'product_price_info',
    'rate_info', 'sold_info', 'seller_info', 'seo_url'];

function search(payload, target) {
    checkProducts(payload.products);
    const total = count(payload.total_products);
    if (payload.query !== target.query || total < payload.products.length ||
        (!payload.products.length && target.page === 1 && total)) throw Error('Invalid search result');
    return { query: target.query, total_products: total,
        products: payload.products.map(row => Object.fromEntries(searchFields.filter(k => Object.hasOwn(row, k))
            .map(k => [k, row[k]]))) };
}

const readers = { product, reviews, products, search };

function normalize(name, payload, target) {
    if (payload?.success !== true || payload.error || (payload.sale_region && payload.sale_region !== target.region) ||
        (payload.region && payload.region !== target.region) ||
        (payload.page != null && count(payload.page) !== target.page)) throw Error('Unexpected response');
    return { data: readers[name](payload, target), cached: payload.cached === true || payload.cached_at != null,
        credits_charged: payload.credits_charged };
}

module.exports = { normalize };
