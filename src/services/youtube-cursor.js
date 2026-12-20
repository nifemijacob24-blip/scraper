const { createHmac, randomBytes } = require('node:crypto');
function expired() {
    throw Object.assign(Error('Invalid continuation'), { statusCode: 400 });
}

// Stateless cursors preserve the source, sort, and previous page boundary.
// Never send YouTube continuations to a paid provider or vice versa.
const secret = process.env.YOUTUBE_CURSOR_SECRET || randomBytes(32);
function prefixFor(target) {
    if (target.comments) return 'ytm1.';
    if (target.search) return 'ytq1.';
    if (target.shorts) return 'yts1.';
    if (target.posts) return 'ytc1.';
    return target.lives ? 'ytl1.' : target.playlists ? 'ytp1.' : 'ytv1.';
}

function sign(target, body) {
    const key = target.kind === 'handle' ? target.value.toLowerCase() : target.path;
    const mode = target.shorts ? 'shorts/' + target.sort :
        target.posts ? 'community-posts' : target.lives ? 'lives' : target.playlists ? 'playlists' : target.sort;
    return createHmac('sha256', secret).update(JSON.stringify([key, mode, body])).digest('base64url');
}

function decodeCursor(value, target) {
    if (value === undefined) return;
    if (typeof value !== 'string' || value.length > 14000 || !/^[\x21-\x7e]+$/.test(value)) expired();
    const prefix = prefixFor(target);
    if (!value.startsWith(prefix)) {
        if (/^yt[vplcsqm]\d+\./.test(value)) expired();
        // Pre-rebuild managed cursors were returned verbatim.
        if (!/^[\w%+/=.-]{8,8192}$/.test(value)) expired();
        return { managed: true, token: value };
    }
    const [, body, signature, ...extra] = value.split('.');
    if (extra.length || !body || sign(target, body) !== signature) expired();
    return JSON.parse(Buffer.from(body, 'base64url'));
}

function encodeCursor(target, managed, { token, version, channel }, items) {
    const ids = items.map(item => item.id);
    if (new Set(ids).size !== ids.length || (!ids.length && (token || target.cursor))) throw Error('Inconsistent channel page');
    if (ids.some(id => target.cursor?.previous?.includes(id)) || (token && token === target.cursor?.token)) expired();
    let continuationToken = null;
    if (token !== null) {
        if (typeof token !== 'string' || !/^[\x21-\x7e]{1,8192}$/.test(token) ||
            (!managed && !version)) throw Error('Invalid next page');
        const body = Buffer.from(JSON.stringify({ managed, token, version, channel, previous: ids })).toString('base64url');
        continuationToken = prefixFor(target) + body + '.' + sign(target, body);
        if (continuationToken.length > 14000) throw Error('Oversized continuation');
    }
    return continuationToken;
}

module.exports = { decodeCursor, encodeCursor, expired };
