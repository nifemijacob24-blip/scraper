const axios = require('axios');
const { agentFor } = require('../services/instagram-basic-profile');
const { videoTarget } = require('../tiktok/video-url');
const { videoItem, trackUrl, normalize: validateTranscript } = require('./tiktok-transcript');

const numeric = value => typeof value === 'string' && /^\d+$/.test(value) ? Number(value) : value;
const count = value => Number.isSafeInteger(numeric(value)) && numeric(value) >= 0;
const validId = id => typeof id === 'string' && /^[1-9]\d{0,19}$/.test(id);
const address = value => typeof value === 'string' && /^https?:\/\//.test(value) ? { url_list: [value] } : undefined;

function publicDetails(item, target) {
    const { author, authorStats, video, music, stats } = item;
    if (!author || !video || !stats || target.url.split('/')[3].toLowerCase() !== '@' + author.uniqueId?.toLowerCase()) {
        throw Error('Incomplete video');
    }
    const detail = {
        aweme_id: item.id, url: target.url, desc: item.desc, desc_language: item.descLanguage,
        create_time: numeric(item.createTime),
        author: { uid: author.id, unique_id: author.uniqueId, sec_uid: author.secUid, nickname: author.nickname,
            verified: author.verified, avatar_thumb: address(author.avatarThumb), avatar_medium: address(author.avatarMedium),
            follower_count: authorStats?.followerCount, following_count: authorStats?.followingCount,
            aweme_count: authorStats?.videoCount, total_favorited: authorStats?.heartCount },
        statistics: { aweme_id: item.id, play_count: numeric(stats.playCount), digg_count: numeric(stats.diggCount),
            share_count: numeric(stats.shareCount), comment_count: numeric(stats.commentCount),
            collect_count: numeric(stats.collectCount) },
        video: { width: video.width, height: video.height, duration: count(video.duration) ? video.duration * 1000 : undefined,
            cover: address(video.cover), dynamic_cover: address(video.dynamicCover), origin_cover: address(video.originCover),
            play_addr: address(video.playAddr), download_addr: address(video.downloadAddr) },
        music: music && { id_str: music.id, title: music.title, author: music.authorName, duration: music.duration,
            play_url: address(music.playUrl), cover_medium: address(music.coverMedium) }
    };
    if (target.trim === 'false') {
        detail.author.signature = author.signature;
        detail.author.avatar_larger = address(author.avatarLarger);
        detail.is_ad = item.isAd;
        detail.share_url = target.url;
        detail.text_extra = item.textExtra;
        detail.challenges = item.challenges?.map(c => ({ cid: c.id, cha_name: c.title, desc: c.desc }));
    }
    return detail;
}

async function readVideo(target, proxy) {
    const { url, id } = videoTarget(target.url);
    if (!id || id !== target.id) throw Error('Invalid video');
    const config = { httpsAgent: agentFor(proxy), proxy: false, signal: AbortSignal.timeout(9600),
        responseType: 'text', maxRedirects: 0, maxContentLength: 3 * 1024 * 1024 };
    const { data: html } = await axios.get(url, config);
    const item = videoItem(html, id);
    const aweme_detail = publicDetails(item, target);
    let transcript = null;
    if (target.get_transcript === 'true' && item.video.subtitleInfos?.length) {
        const result = await axios.get(trackUrl(item), { ...config, maxContentLength: 1024 * 1024 });
        transcript = validateTranscript({ id, url, transcript: result.data }, target, true).data.transcript;
    }
    return { success: true, status_code: 0, aweme_detail, transcript };
}

function hasAsset(value, depth = 0) {
    if (typeof value === 'string') return /^https:\/\/[^/\s]+\/\S+$/i.test(value);
    return depth < 4 && !!value && typeof value === 'object' && Object.values(value).some(v => hasAsset(v, depth + 1));
}

function normalize(raw, target, direct = false) {
    const detail = raw?.aweme_detail;
    const stats = detail?.statistics;
    if (raw?.success !== true || raw.error || (raw.status_code != null && raw.status_code !== 0) ||
        !validId(detail?.aweme_id) || (target.id && detail.aweme_id !== target.id) ||
        (stats?.aweme_id != null && stats.aweme_id !== detail.aweme_id) ||
        !validId(detail.author?.uid) || !detail.author.unique_id || typeof detail.desc !== 'string' ||
        !count(stats?.play_count) || !count(stats?.digg_count) || !count(stats?.comment_count) ||
        !count(stats?.share_count)) throw Error('Invalid video details');
    if (!detail.image_post_info?.images?.length && (!detail.video?.cover?.url_list?.length ||
        !detail.video.play_addr?.url_list?.length || !count(detail.video.duration))) throw Error('Missing video');
    const cached = !direct && (raw.cached === true || raw.cached_at != null);
    const data = { status_code: raw.status_code, aweme_detail: detail, transcript: null,
        cached, cached_at: cached ? raw.cached_at ?? null : null };
    if (raw.status_msg === '') data.status_msg = '';
    if (target.get_transcript === 'true' && raw.transcript) {
        if (typeof raw.transcript !== 'string' || /^\s*</.test(raw.transcript)) throw Error('Invalid transcript');
        data.transcript = raw.transcript;
    }
    if (target.download_media === 'true') {
        const assets = raw.download_media_urls ?? detail.download_media_urls;
        if (!hasAsset(assets)) throw Error('Missing media download');
        data.download_media_urls = assets;
    }
    return { data, cached, credits_charged: direct ? 1 : raw.credits_charged };
}

module.exports = { normalize, readVideo };
