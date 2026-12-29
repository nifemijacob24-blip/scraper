const axios = require('axios');
const { agentFor } = require('../services/instagram-basic-profile');

const id = value => typeof value === 'string' && /^[1-9]\d{0,19}$/.test(value);
const count = value => Number.isSafeInteger(value) && value >= 0;
const facebook = value => typeof value === 'string' && /^https:\/\/(?:(?:www|m|web)\.)?facebook\.com\//i.test(value);

function *results(html) {
    if (/<title[^>]*>[^<]*(?:checkpoint|security check|log into facebook)/i.test(html)) throw Error('Unavailable page');
    for (const match of html.matchAll(/<script\b[^>]*type="application\/json"[^>]*>([\s\S]*?)<\/script>/gi)) {
        if (!match[1].includes('__bbox')) continue;
        let root;
        try { root = JSON.parse(match[1]); } catch { continue; }
        const stack = [root];
        while (stack.length) {
            const item = stack.pop();
            if (item.__bbox?.result?.data) yield item.__bbox.result;
            else for (const child of Object.values(item)) if (child && typeof child === 'object') stack.push(child);
        }
    }
}

async function documentFor(url, proxy, signal = AbortSignal.timeout(9400)) {
    const { data } = await axios.get(url, {
        httpsAgent: agentFor(proxy), proxy: false, signal, responseType: 'text',
        maxContentLength: 6 * 1024 * 1024, maxRedirects: 1,
        beforeRedirect(options) {
            const next = new URL(options.href);
            const requested = new URL(url).pathname.toLowerCase().replace(/\/$/, '');
            const path = next.pathname.toLowerCase().replace(/\/$/, '');
            // Numeric profile URLs redirect to a handle. checkProfile still requires the original ID.
            const alias = /^\/\d+$/.test(requested) && /^\/[a-z0-9][\w.-]{0,99}$/.test(path) &&
                !/^\/(?:login|checkpoint|recover|challenge|.*\.php)$/.test(path);
            if (!facebook(next.href) || (path !== requested && !alias)) throw Error('Unexpected redirect');
        },
        headers: { Accept: 'text/html', 'Accept-Language': 'en-US,en;q=0.9' }
    });
    return data;
}

function checkProfile(user, target) {
    const handle = target.pageId || target.url.split('/').pop();
    if (!id(user?.id) || typeof user.name !== 'string' || !user.name.trim() || !facebook(user.url) ||
        (id(handle) ? user.id !== handle : new URL(user.url).pathname.toLowerCase().replace(/\/$/, '') !== '/' + handle.toLowerCase())) {
        throw Error('Mismatched profile');
    }
    if (user.isPrivate === true) throw Object.assign(Error('Unavailable'), { statusCode: 404 });
}

function validate(raw, direct) {
    if (!raw || raw.error || (!direct && raw.success !== true) || raw.success === false) throw Error('Invalid response');
}

function result(raw, data, direct) {
    return { data, cached: !direct && (raw.cached === true || raw.cached_at != null),
        credits_charged: direct ? 1 : raw.credits_charged };
}

module.exports = { results, documentFor, checkProfile, validate, result, id, count, facebook };
