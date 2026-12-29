const { searchHandler } = require('../tiktok/search');
const { endpoint, getComments } = require('../services/facebook-post-comments');
const { validCursor } = require('../scrapers/facebook-group-posts');

function postUrl(value) {
    const invalid = 'Provide a Facebook post URL in url or the feedback_id from the post.';
    if (typeof value !== 'string' || value.length > 4096 ||
        !/^https?:\/\/(?:(?:www|m|web|mbasic)\.)?facebook\.com\//i.test(value.trim())) throw Error(invalid);
    const { pathname, searchParams } = new URL(value);
    const path = pathname.replace(/\/$/, '');
    const base = 'https://www.facebook.com';
    if (/^\/(?:groups\/[\w.-]+\/(?:posts|permalink)|[\w.-]+\/(?:posts|videos|photos)|reel|posts|videos|share(?:\/[prv])?)\/[\w.-]+$/.test(path)) {
        return base + path + (path.startsWith('/groups/') ? '/' : '');
    }
    const key = { '/watch': 'v', '/story.php': 'story_fbid', '/permalink.php': 'story_fbid',
        '/photo': 'fbid', '/photo.php': 'fbid', '/video.php': 'v' }[path];
    if (!key || !/^[\w.-]+$/.test(searchParams.get(key) || '')) throw Error(invalid);
    const params = new URLSearchParams({ [key]: searchParams.get(key) });
    if (searchParams.has('id')) {
        if (!/^\d+$/.test(searchParams.get('id'))) throw Error(invalid);
        params.set('id', searchParams.get('id'));
    }
    return base + path + '?' + params;
}

function commentsTarget({ url, feedback_id, sort = 'most_relevant', cursor, cache_max_age }) {
    if (cache_max_age !== undefined) throw Error('Facebook post comments require fresh results. Omit cache_max_age.');
    if (!['most_relevant', 'all'].includes(sort)) throw Error('Set sort to most_relevant or all.');
    if (cursor !== undefined && !validCursor(cursor)) throw Error('Use the cursor from the previous page, or omit cursor to start over.');
    if (feedback_id !== undefined) {
        if (typeof feedback_id !== 'string' || !/^[\w+/-]{1,1024}={0,2}$/.test(feedback_id.trim())) {
            throw Error('Use the feedback_id from the Facebook post or omit it and supply url.');
        }
        return { feedback_id: feedback_id.trim(), sort, cursor };
    }
    return { url: postUrl(url), sort, cursor };
}

function postComments(options) {
    return searchHandler({ endpoint, searchTarget: commentsTarget, defaultLookup: getComments,
        logParams: ({ feedback_id, sort, cursor }) => ({ byFeedbackId: !!feedback_id, sort, paginated: !!cursor })
    }, options);
}

module.exports = { postComments, commentsTarget, postUrl };
