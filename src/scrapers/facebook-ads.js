function invalid() {
    throw Object.assign(Error('Invalid ad response'), { statusCode: 502 });
}

function numeric(value) {
    if (Number.isSafeInteger(value)) value = String(value);
    if (typeof value !== 'string' || !/^[1-9]\d{0,24}$/.test(value)) invalid();
    return value;
}

function adRow(ad) {
    const snap = ad?.snapshot;
    const id = numeric(ad?.ad_archive_id);
    const pageId = numeric(ad.page_id ?? snap?.page_id);
    const name = ad.page_name || snap?.page_name;
    if (!snap || typeof ad.is_active !== 'boolean' || typeof name !== 'string' || !name.trim()) invalid();
    let bodyText = "";
    if (typeof snap.body === 'string') {
        bodyText = snap.body.replace(/<br\s*\/?>/gi, '\n');
    } else if (snap.body && typeof snap.body.text === 'string') {
        bodyText = snap.body.text.replace(/<br\s*\/?>/gi, '\n');
    } else if (snap.body && typeof snap.body.markup === 'string') {
        bodyText = snap.body.markup.replace(/<br\s*\/?>/gi, '\n');
    }

    const adImages = Array.isArray(snap.images)
        ? snap.images.map(img => img.resized_image_url || img.original_image_url).filter(Boolean)
        : [];

    const carousel = Array.isArray(snap.cards) ? snap.cards.map(c => ({
        title: typeof c.title === 'string' ? c.title : null,
        image: c.resized_image_url || c.original_image_url || null,
        link_url: typeof c.link_url === 'string' ? c.link_url : null
    })) : [];

    if (!bodyText.trim() && !adImages.length && !carousel.some(card => card.title || card.image || card.link_url) &&
        ![snap.title, snap.link_url].some(value => typeof value === 'string' && value.trim()) &&
        !snap.videos?.some(video => video.video_sd_url || video.video_hd_url)) invalid();
    return {
        id,
        is_active: ad.is_active,
        start_date: ad.start_date || null,
        end_date: ad.end_date || null,
        platforms: Array.isArray(ad.publisher_platform) ? ad.publisher_platform : [],
        advertiser: {
            id: pageId,
            name,
            profile_url: snap.page_profile_uri || null,
            profile_picture: snap.page_profile_picture_url || null
        },
        creative: {
            format: snap.display_format || "UNKNOWN",
            body_text: bodyText,
            cta_text: typeof snap.cta_text === 'string' ? snap.cta_text : (typeof snap.cta_type === 'string' ? snap.cta_type : null),
            destination_url: typeof snap.link_url === 'string' ? snap.link_url : null,
            images: adImages,
            carousel: carousel,
            videos: Array.isArray(snap.videos) ? snap.videos.map(v => ({
                hd_url: v.video_hd_url || null,
                sd_url: v.video_sd_url || null,
                preview_image: v.video_preview_image_url || null
            })) : []
        }
    };
}

function details(payload, target) {
    const snap = payload.snapshot;
    const row = adRow({ snapshot: snap, ad_archive_id: payload.adArchiveID, is_active: payload.isActive,
        page_id: payload.pageID, page_name: payload.pageName, publisher_platform: payload.publisherPlatform });
    if (row.id !== target.id) invalid();
    const { carousel, body_text, cta_text, destination_url, images, videos } = row.creative;
    const titles = carousel.map(card => card.title).filter(Boolean);
    const pictures = carousel.map(card => card.image).filter(Boolean);
    const reach = payload.aaa_info;
    return {
        ad_id: row.id, is_active: row.is_active,
        duration: { start: payload.startDateString || null, end: payload.endDateString || null },
        advertiser: { ...row.advertiser, instagram_handle: snap.instagram_actor_name || null },
        creative: {
            body_text, title: titles.join(' | ') || (typeof snap.title === 'string' ? snap.title : ''),
            caption: typeof snap.caption === 'string' ? snap.caption : null, cta_text,
            destination_url: destination_url || carousel[0]?.link_url || '',
            images: pictures.length ? pictures : images, videos
        },
        platforms: row.platforms,
        audience_reach: reach ? { total_reach: reach.eu_total_reach ?? null, age_targeting: reach.age_audience ?? null,
            gender_targeting: reach.gender_audience ?? null, locations: reach.location_audience ?? [] } : null
    };
}

function transcript(payload, target) {
    if (numeric(payload.ad_id) !== target.id || typeof payload.transcript_available !== 'boolean') invalid();
    const available = payload.transcript_available;
    if (available ? typeof payload.transcript !== 'string' || !payload.transcript.trim() : !!payload.transcript) invalid();
    return { ad_id: target.id, url: 'https://www.facebook.com/ads/library?id=' + target.id,
        transcript_available: available, transcript: available ? payload.transcript : null };
}

function results(payload, target, search) {
    const { results: companyRows = payload.ads } = payload;
    const rows = search ? payload.searchResults : companyRows;
    const cursor = payload.cursor || null;
    const total = payload.searchResultsCount;
    if (!Array.isArray(rows) || (total != null && (!Number.isSafeInteger(total) || total < 0)) ||
        (cursor && (typeof cursor !== 'string' || !cursor.trim() || cursor === target.cursor)) ||
        (payload.has_more === true && !cursor) || (rows.length && total === 0)) invalid();
    if (!rows.length) {
        if (cursor || (!target.cursor && total > 0)) invalid();
        if (search) {
            if (!target.cursor && total !== 0) invalid();
        } else {
            const terminal = total === 0 || payload.has_more === false || payload.cursor === null || target.cursor;
            if (!terminal || payload.cursor != null || (payload.has_more !== undefined && payload.has_more !== false) ||
                (payload.ads !== undefined && (!Array.isArray(payload.ads) || payload.ads.length))) invalid();
        }
    }
    const ads = rows.map(adRow);
    if (new Set(ads.map(ad => ad.id)).size !== ads.length ||
        (target.pageId && ads.some(ad => ad.advertiser.id !== target.pageId))) invalid();
    return { ...(search && { total_results: total ?? null }), has_more: !!cursor, cursor, ads };
}

function normalize(kind, payload, target) {
    if (payload?.success !== true || payload.error) invalid();
    const raw = payload.data ?? payload;
    if (raw.error || raw.success === false) invalid();
    const data = kind === 'ad' ? details(raw, target) : kind === 'transcript' ? transcript(raw, target) :
        results(raw, target, kind === 'search');
    return { data, cached: payload.cached === true || payload.cached_at != null,
        credits_charged: data.transcript_available === false || (kind === 'company' && !data.ads.length)
            ? 0 : payload.credits_charged };
}

module.exports = { normalize };
