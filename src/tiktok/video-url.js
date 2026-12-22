function videoTarget(url, allowPhoto = false) {
    const invalid = 'Provide a TikTok video URL such as https://www.tiktok.com/@handle/video/123456789.';
    if (typeof url !== 'string' || /[\x00-\x1f\\]/.test(url)) throw Error(invalid);
    let link;
    try { link = new URL(url); } catch { throw Error(invalid); }
    if (!['http:', 'https:'].includes(link.protocol) || link.port || link.username || link.password) throw Error(invalid);
    const main = ['www.tiktok.com', 'tiktok.com', 'm.tiktok.com'].includes(link.hostname);
    const video = main && link.pathname.match(/^\/@([\w.]{1,30})\/(video|photo)\/([1-9]\d{0,19})\/?$/);
    if (video && !allowPhoto && video[2] === 'photo') throw Error(invalid);
    const short = (main && /^\/t\/[\w-]{4,64}\/?$/.test(link.pathname)) ||
        (['vm.tiktok.com', 'vt.tiktok.com'].includes(link.hostname) && /^\/[\w-]{4,64}\/?$/.test(link.pathname));
    if (!video && !short) throw Error(invalid);
    const canonical = video ? 'https://www.tiktok.com/@' + video[1] + '/' + video[2] + '/' + video[3] :
        'https://' + link.hostname + link.pathname;
    return { url: canonical, id: video ? video[3] : undefined };
}

module.exports = { videoTarget };
