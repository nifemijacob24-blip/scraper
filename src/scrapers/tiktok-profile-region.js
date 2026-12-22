function normalize(raw, { handle }) {
    if (raw?.success !== true || raw.error || typeof raw.handle !== 'string' ||
        raw.handle.replace(/^@/, '').toLowerCase() !== handle || typeof raw.profile_url !== 'string' ||
        typeof raw.region !== 'string' || !/^[a-z]{2}$/i.test(raw.region)) throw Error('Incomplete profile region');
    const link = new URL(raw.profile_url);
    if (link.protocol !== 'https:' || !['www.tiktok.com', 'tiktok.com'].includes(link.hostname) ||
        link.username || link.password || link.port || link.pathname.toLowerCase().replace(/\/$/, '') !== '/@' + handle) {
        throw Error('Unexpected profile');
    }
    return { data: { handle, profile_url: 'https://www.tiktok.com/@' + handle, region: raw.region.toUpperCase() },
        cached: raw.cached === true || raw.cached_at != null, credits_charged: raw.credits_charged };
}

module.exports = { normalize };
