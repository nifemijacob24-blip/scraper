// src/utils/notifier.js
// The application loads its environment at startup. Offline tests must never
// inherit live API or webhook credentials from the project file.
if (!process.env.NODE_TEST_CONTEXT) require('dotenv').config({ quiet: true });

async function notifyFailure({ endpoint, params, statusCode, errorMsg, stage, warning = false }) {
    const legacy = process.env.WEBHOOK_URL;
    const webhookUrl = process.env.DISCORD_WEBHOOK_URL ||
        (stage && /^https:\/\/(?:discord\.com|discordapp\.com)\/api\/webhooks\//i.test(legacy) && legacy);
    
    if (!webhookUrl) {
        console.warn("⚠️ Discord webhook URL not set in .env");
        return false;
    }

    const payload = {
        username: "API Monitor",
        allowed_mentions: { parse: [] },
        embeds: [{
            title: warning ? `⚠️ ${stage} attempt warning: ${endpoint}` : `🚨 ${stage || 'Endpoint'} Failure: ${endpoint}`,
            color: warning ? 0xffaa00 : 16711680,
            fields: [
                { name: "Status Code", value: statusCode.toString(), inline: true },
                { name: "Error", value: errorMsg, inline: false },
                { name: "Params", value: `\`\`\`json\n${JSON.stringify(params, null, 2)}\n\`\`\``, inline: false }
            ],
            timestamp: new Date().toISOString()
        }]
    };

    try {
        const response = await fetch(webhookUrl, {
            method: 'POST',
            signal: AbortSignal.timeout(5000),
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(payload)
        });
        if (!response.ok) console.error('Discord webhook rejected alert:', response.status);
        return response.ok;
    } catch {
        console.error("Failed to send Discord notification");
        return false;
    }
}

// Suppress repeated alerts for the same stage without hiding a total outage.
const lastAlert = new Map();
function notifyProfileFailure({ stage, statusCode, errorMsg, userId, handle, posts, highlights, shortcode, transcript, search, taggedPosts, comments }) {
    const endpoint = comments ? '/v1/instagram/post/comments' : taggedPosts ? '/v1/instagram/user/tagged-posts' :
        search ? '/v1/instagram/search' : transcript ? '/v1/instagram/transcript' : shortcode ? '/v1/instagram/post' :
        highlights ? '/v1/instagram/user/highlights' : posts ? '/v1/instagram/user/posts' :
        handle ? '/v1/instagram/profile' : '/v1/instagram/basic-profile';
    const key = endpoint + '/' + stage;
    const now = Date.now();
    if (now - (lastAlert.get(key) ?? 0) < 60000) return;
    lastAlert.set(key, now);
    return notifyFailure({
        endpoint, params: search ? {} : shortcode ? { shortcode } : handle ? { handle } : { userId }, stage, statusCode, errorMsg
    });
}

function notifyChannelFailure({ stage, statusCode, method = 'GET', videos, playlists, lives, posts, shorts, video, transcript, search, comments }) {
    const endpoint = comments ? '/v1/youtube/video/comments' : search ? '/v1/youtube/search' : transcript ? '/v1/youtube/transcript' : video ? '/v1/youtube/video' : '/v1/youtube/channel' + (shorts ? '/shorts' : posts ? '/community-posts' :
        lives ? '/lives' : playlists ? '/playlists' : videos ? '/videos' : '');
    const key = endpoint + '/' + stage;
    const now = Date.now();
    if (now - (lastAlert.get(key) ?? 0) < 60000) return;
    lastAlert.set(key, now);
    return notifyFailure({ endpoint, stage, statusCode, params: { platform: 'YouTube', method },
        errorMsg: stage === 'Queue' ? 'YouTube lookup capacity reached.' : 'YouTube lookup failed.' });
}

module.exports = { notifyFailure, notifyProfileFailure, notifyChannelFailure };
