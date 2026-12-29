const fields = list => list.split(' ');
const account = fields('profile_pic_url friendship_status has_onboarded_to_text_post_app pk text_post_app_is_private username text_post_app_remove_mention_entrypoint platform_newsletter_info platform_podcast_info platform_podcast_episode_info follower_count profile_context_facepile_users text_post_app_public_views hd_profile_pic_versions is_verified biography text_app_biography full_name bio_links profile_tags transparency_label show_text_post_app_badge gating id is_active_on_text_post_app is_meta_ai_bot');
const basic = fields('id pk caption code like_count taken_at url');
const full = basic.concat(fields('text_post_app_info media_type original_height original_width image_versions2 video_versions giphy_media_info carousel_media caption_add_on text_app_glimmer_post_info accessibility_caption permalink canonical_url usertags product_type is_dash_eligible number_of_qualities video_dash_manifest has_audio is_paid_partnership audio location play_count view_count devices transcription_data text_app_music_info fbid audience additional_like_count original_lang_for_translations detected_language source_type metaPlace meta_place ai_label_info like_and_view_counts_disabled'));
const pick = (row, keys) => Object.fromEntries(keys.filter(k => row[k] !== undefined).map(k => [k, row[k]]));

function valid(ok) {
    if (!ok) throw Error('Invalid Threads response');
}

function user(row) {
    valid(typeof row?.username === 'string' && /^[\w.]{1,30}$/.test(row.username) &&
        typeof (row.pk ?? row.id) === 'string' && (row.pk ?? row.id).length);
    return pick(row, account);
}

function media(row, target) {
    valid(typeof row?.code === 'string' && /^[\w-]{5,32}$/.test(row.code) &&
        typeof (row.id ?? row.pk) === 'string' && (row.id ?? row.pk).length &&
        Number.isSafeInteger(row.taken_at) && row.taken_at > 0);
    const author = user(row.user);
    valid(!author.text_post_app_is_private);
    const post = pick(row, target.trim === 'true' ? basic : full);
    post.user = author;
    post.url = 'https://www.threads.com/@' + author.username + '/post/' + post.code;
    return post;
}

function normalize(kind, raw, target, fromProxy = false) {
    valid(raw && (fromProxy || raw.success === true) && !raw.error);
    const cached = !fromProxy && (raw.cached === true || raw.credits_charged === 0);
    const timestamp = cached && typeof raw.cached_at === 'string' && Number.isFinite(Date.parse(raw.cached_at)) ? raw.cached_at : null;
    const list = (rows, map, key) => {
        valid(Array.isArray(rows));
        const result = rows.map(map);
        return [...new Map(result.map(item => [item[key], item])).values()];
    };
    const posts = rows => list(rows, row => media(row, target), 'code');
    let data;
    if (kind === 'profile') {
        data = user(raw);
        valid(data.username.toLowerCase() === target.handle && Number.isSafeInteger(data.follower_count) && data.follower_count >= 0);
        if (cached) Object.assign(data, { cached, cached_at: timestamp });
    } else if (kind === 'post') {
        const post = media(raw.post, target);
        const [, handle, code] = target.url.match(/\/(?:@([\w.]+)\/post|t)\/([\w-]+)$/);
        valid(post.code === code && (!handle || post.user.username.toLowerCase() === handle.toLowerCase()));
        data = { post, comments: posts(raw.comments), threadItems: posts(raw.threadItems ?? []),
            relatedPosts: posts(raw.relatedPosts ?? []), cached, cached_at: timestamp };
    } else if (kind === 'users') {
        data = { users: list(raw.users, user, 'username') };
    } else {
        let rows = posts(raw.posts);
        if (kind === 'posts') {
            valid(rows.every(row => row.user.username.toLowerCase() === target.handle));
        } else if (target.start_date || target.end_date) {
            rows = rows.filter(row => {
                const day = new Date(row.taken_at * 1000).toISOString().slice(0, 10);
                return (!target.start_date || target.start_date <= day) && (!target.end_date || day <= target.end_date);
            });
        }
        data = { posts: rows };
    }
    return { data, cached };
}

module.exports = { normalize };
