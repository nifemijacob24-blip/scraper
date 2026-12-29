const axios = require('axios');
const cheerio = require('cheerio');
const { agentFor } = require('../services/instagram-basic-profile');

const MARKETPLACE_MAP = {
    us: { domain: 'amazon.com', country: 'us' },
    uk: { domain: 'amazon.co.uk', country: 'gb' },
    de: { domain: 'amazon.de', country: 'de' },
    ca: { domain: 'amazon.ca', country: 'ca' },
    fr: { domain: 'amazon.fr', country: 'fr' },
    es: { domain: 'amazon.es', country: 'es' },
    it: { domain: 'amazon.it', country: 'it' },
    in: { domain: 'amazon.in', country: 'in' },
    jp: { domain: 'amazon.co.jp', country: 'jp' },
    au: { domain: 'amazon.com.au', country: 'au' }
};

const asinPattern = /^[A-Z0-9]{10}$/;
const clean = value => typeof value === 'string' ? value.replace(/\s+/g, ' ').trim() || null : null;

function valid(ok) {
    if (!ok) throw Error('Invalid Amazon result');
}

function number(value) {
    if (Number.isFinite(value)) return value;
    const digits = clean(value)?.match(/\d[\d.,\s]*/)?.[0].trim();
    if (!digits) return null;
    const decimal = digits.match(/[.,](\d{1,2})$/);
    const raw = digits.replace(/\D/g, '');
    return Number(raw) / (decimal ? 10 ** decimal[1].length : 1);
}

function reviews(value) {
    const match = clean(value)?.match(/\d[\d,.\s]*/);
    if (!match || /[kmb]\+?\)?$/i.test(value.trim())) return null;
    return Number(match[0].replace(/\D/g, ''));
}

function product($, target) {
    const asin = $('#ASIN, input[name="ASIN"]').first().val() ||
        $('link[rel="canonical"]').attr('href')?.match(/\/dp\/([A-Z0-9]{10})\b/)?.[1];
    valid(asin === target.asin);
    const text = selector => clean($(selector).first().text());
    const all = selector => $(selector).map((_, el) => clean($(el).text())).get();
    const price = text('#corePriceDisplay_desktop_feature_div .a-price .a-offscreen, #corePrice_desktop .a-price .a-offscreen, #price_inside_buybox, #priceblock_ourprice, #newBuyBoxPrice, #apex_desktop .priceToPay .a-offscreen');
    const specifications = Object.create(null);
    $('#prodDetails tr, #productDetails_techSpec_section_1 tr').each((_, el) => {
        const key = clean($(el).find('th, td.prodDetSectionEntry').text());
        const value = clean($(el).find('td:not(.prodDetSectionEntry)').text());
        if (key && value) specifications[key] = value;
    });
    const variants = $('[data-defaultasin], [data-dp-url]').map((_, el) =>
        $(el).attr('data-defaultasin') || $(el).attr('data-dp-url')?.match(/\/dp\/([A-Z0-9]{10})/)?.[1]).get();
    const images = $('#landingImage, #imgBlkFront, #altImages img').map((_, el) =>
        $(el).attr('data-old-hires') || $(el).attr('src')).get().filter(src => src.includes('/images/I/'));
    return {
        asin, title: text('#productTitle'),
        brand: text('#bylineInfo, #brand, .po-brand .a-span9')?.replace(/^Visit the | Store$|^Brand:\s*/gi, ''),
        price: number(price), currency: price?.match(/[$€£¥₹￥]/)?.[0],
        rating: number($('#acrPopover').attr('title') || text('#acrPopover .a-icon-alt')),
        reviews_count: reviews(text('#acrCustomerReviewText')), availability: text('#availability'),
        is_prime: $('#buybox .a-icon-prime, #apex_desktop .a-icon-prime').length ? true : null,
        categories: all('#wayfinding-breadcrumbs_feature_div li a'), images,
        description: all('#feature-bullets li span.a-list-item'), about_product: text('#productDescription'),
        specifications, variants: variants.filter(id => asinPattern.test(id) && id !== asin)
    };
}

function search($, target) {
    valid(clean($('#twotabsearchtextbox').val())?.toLowerCase() === clean(target.keyword).toLowerCase());
    const page = $('.s-pagination-selected').first().text().trim();
    valid(page === String(target.page) || (!page && target.page === 1 && !$('.s-pagination-strip').length));
    return $('[data-component-type="s-search-result"][data-asin]').map((_, el) => {
        const card = $(el);
        const text = selector => clean(card.find(selector).first().text());
        return {
            asin: card.attr('data-asin'), name: text('h2 span') || card.find('img.s-image').attr('alt'),
            image: card.find('img.s-image').attr('src'), price: number(text('.a-price .a-offscreen')),
            rating: number(text('i[class*="a-icon-star"] .a-icon-alt')),
            reviews_count: reviews(text('a[href*="#customerReviews"] span, span.s-underline-text'))
        };
    }).get();
}

function storefront($, target) {
    const canonical = $('link[rel="canonical"]').attr('href');
    valid(canonical?.replace(/\/$/, '') === target.url);
    return $('.trending-asin-carousel-element, li.feed-carousel-element-container[data-asin]').map((_, el) => {
        const card = $(el);
        const asin = card.attr('data-csa-c-item-id') || card.attr('data-asin')?.replace(/^amzn1\.asin\./, '');
        const image = card.find('img').first();
        return { asin, image: image.attr('data-src') || image.attr('src'),
            price: number(card.find('.a-price .a-offscreen').first().text()),
            name: image.attr('alt') === 'Product image' ? null : image.attr('alt') };
    }).get();
}

function endpoint(target) {
    if (target.url) return target.url;
    const origin = 'https://www.' + MARKETPLACE_MAP[target.marketplace].domain;
    return origin + (target.asin ? '/dp/' + target.asin + '?th=1&psc=1' :
        '/s?k=' + encodeURIComponent(target.keyword) + (target.page === 1 ? '' : '&page=' + target.page));
}

async function read(target, proxy) {
    const { data } = await axios.get(endpoint(target), {
        httpsAgent: agentFor(proxy), proxy: false, maxRedirects: 0, maxContentLength: 6500000,
        signal: AbortSignal.timeout(9100), responseType: 'text',
        headers: { 'Accept-Language': 'en-US', 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36' }
    });
    const $ = cheerio.load(data, { xml: { xmlMode: false } });
    valid(!$('#captchacharacters, form[action*="validateCaptcha"], #ap_signin_form').length);
    return target.asin ? product($, target) : target.url ? storefront($, target) : search($, target);
}

function imageUrl(value) {
    if (!clean(value)) return null;
    const url = new URL(value);
    return url.protocol === 'https:' && !url.username && !url.password &&
        /(^|\.)(media-amazon\.com|ssl-images-amazon\.com|images-amazon\.com|amazon\.com)$/i.test(url.hostname) ? url.href : null;
}

function normalize(raw, target) {
    valid(raw && !raw.error && raw.success !== false);
    const source = raw.data ?? raw;
    const domain = MARKETPLACE_MAP[target.marketplace || 'us'].domain;
    function fields(row) {
        const price = number(row.price), rating = number(row.rating);
        const count = row.reviews_count ?? row.reviewsCount ?? null;
        valid((price == null || price >= 0) && (rating == null || (rating >= 0 && rating <= 5)));
        return { price, rating, reviews_count: Number.isSafeInteger(count) && count >= 0 ? count : null };
    }
    if (target.asin) {
        const row = source.product || source;
        const title = clean(row.title || row.name);
        valid(row.asin === target.asin && title);
        const strings = items => Array.isArray(items) ? items.map(clean).filter(Boolean) : [];
        return { data: { data: {
            asin: target.asin, title, ...fields(row), url: endpoint(target), brand: clean(row.brand),
            currency: clean(row.currency), availability: clean(row.availability),
            is_prime: typeof row.is_prime === 'boolean' ? row.is_prime : null,
            categories: strings(row.categories), description: strings(row.description),
            about_product: clean(row.about_product), variants: [...new Set(strings(row.variants).filter(id => asinPattern.test(id)))],
            images: [...new Set(strings(row.images).map(imageUrl).filter(Boolean))],
            specifications: Object.fromEntries(Object.entries(row.specifications || {}).filter(([, value]) => clean(value)))
        } } };
    }
    if (target.page && !Array.isArray(source)) {
        const page = source.page ?? raw.page;
        valid(page == null ? target.page === 1 : Number(page) === target.page);
        valid(!source.keyword || source.keyword === target.keyword);
    }
    const list = Array.isArray(source) ? source : source.products ?? source.items ?? source.results ?? source.trendingPicks;
    valid(Array.isArray(list));
    const products = [], seen = new Set();
    for (const row of list) {
        valid(row && !row.error);
        let asin = row.asin;
        if (target.url && row.url?.includes('/getProductDetails/')) {
            const [shop, id] = row.url.split('?')[0].split('/getProductDetails/');
            valid(shop === target.url && (!asin || asin === id));
            asin = id;
        }
        const name = clean(row.name || row.title), image = imageUrl(row.image);
        valid(typeof asin === 'string' && asinPattern.test(asin) && (name || (target.url && image)));
        if (seen.has(asin)) continue;
        seen.add(asin);
        const info = fields(row);
        if (target.url) delete info.reviews_count;
        products.push({ asin, name, ...info, image, url: 'https://www.' + domain + '/dp/' + asin });
    }
    valid(products.length > 0);
    const total_products_extracted = products.length;
    return { data: target.url ? { storefront_url: target.url, products, total_products_extracted } :
        { keyword: target.keyword, marketplace: target.marketplace, page: target.page, products, total_products_extracted, total_results: products.length } };
}

function anyApiResult(payload, target) {
    const output = payload?.output;
    if (output?.found === false && output.reason === 'not_found' && output.data === null) {
        throw Object.assign(Error('Unavailable'), { statusCode: 404 });
    }
    const items = output?.data?.items;
    valid(output?.found === true && Array.isArray(items) && items.length > 0);
    for (const item of items) {
        valid(clean(item?.title) && typeof item.asin === 'string' && asinPattern.test(item.asin));
        if (item.url || target.asin) {
            const url = new URL(item.url);
            const domain = MARKETPLACE_MAP[target.marketplace].domain;
            valid([domain, 'www.' + domain].includes(url.hostname) && /^https?:$/.test(url.protocol));
            const id = url.pathname.match(/\/(?:dp|gp\/product)\/([A-Z0-9]{10})\b/)?.[1];
            valid(id ? id === item.asin : !target.asin);
        }
    }
    const cached = payload.replayed === true;
    // Amazon search selects its page from the URL. The response contains items only.
    if (!target.asin) {
        valid(items.length <= 20);
        return { data: items, cached };
    }
    const row = items.find(item => item.asin === target.asin);
    valid(row);
    return { cached, data: {
        asin: row.asin, title: row.title, brand: row.brand, price: row.price,
        currency: row.currency, rating: row.rating, reviews_count: row.reviewsCount,
        availability: typeof row.inStock === 'boolean' ? (row.inStock ? 'In stock' : 'Out of stock') : null,
        images: [row.image, ...(Array.isArray(row.images) ? row.images : [])],
        categories: [row.category], description: row.features, variants: row.variantAsins
    } };
}

module.exports = { MARKETPLACE_MAP, read, normalize, asinPattern, endpoint, anyApiResult };
