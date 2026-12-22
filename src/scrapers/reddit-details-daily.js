const axios = require('axios');
const cheerio = require('cheerio');
const { agentFor } = require('../services/instagram-basic-profile');
const { publicFields, sidebarGuidance } = require('./reddit-details');

const origin = 'https://submouse.com';
const calendar = new Intl.DateTimeFormat('en-US', { timeZone: 'UTC', month: 'short', day: 'numeric', year: 'numeric' });
function invalid() { throw Error('Incomplete community statistics'); }

// The page must independently confirm the community name and creation day.
// Never copy the directory's subscriber count or old rule text.
function dailyProfile(identity, html, now, maxAgeMs) {
    const name = identity.display_name;
    const url = origin + '/r/' + name + '/';
    const $ = cheerio.load(html);
    const label = 'r/' + name;
    if ($('link[rel="canonical"]').attr('href') !== url || $('h1').first().text().trim() !== label ||
        $('form[action*="challenge"], form[action*="captcha"]').length) invalid();
    const schema = $('script[type="application/ld+json"]').toArray().map(el => JSON.parse($(el).text()));
    const page = schema.find(s => s?.['@type'] === 'WebPage');
    const faq = schema.find(s => s?.['@type'] === 'FAQPage');
    if (page?.url !== url || page.about?.name !== label || !Array.isArray(faq?.mainEntity)) invalid();
    const answers = faq.mainEntity.map(q => q.acceptedAnswer?.text).filter(v => typeof v === 'string');
    const created = new Date(identity.created_utc * 1000);
    const creation = answers.find(a => a.startsWith(label + ' was created on '));
    if (!creation?.startsWith(label + ' was created on ' + calendar.format(created) + ',')) invalid();
    const answer = answers.find(a => a.startsWith(label + ' has '));
    const match = answer?.slice(label.length).match(/^ has (\d{1,3}(?:,\d{3})*|\d+) subscribers \(([A-Z][a-z]{2} \d{1,2}, \d{4})\)/);
    const time = Date.parse(page.dateModified);
    if (!match || !Number.isFinite(time) || time > now || calendar.format(time) !== match[2]) invalid();
    // The counts are dated to a day, not a second. Enforce age using the
    // earliest instant of that UTC day. Report the actual publication time.
    const day = Math.floor(time / 86400000) * 86400000;
    if (!Number.isFinite(maxAgeMs) || now - day > maxAgeMs) return;
    const heading = title => $('h2').filter((_, el) => $(el).text().trim() === title + label).first();
    const description = heading('About ').nextUntil('h2', 'blockquote').first().text().trim();
    const section = heading('Rules of ').nextUntil('h2');
    const expected = section.filter('p').first().text().match(/\blist (\d+) rules?\b/);
    const rules = section.filter('ol').first().children('li').toArray().map(el => $(el).text().trim());
    if (!description || !expected || !rules.length || rules.length > Number(expected[1]) || rules.some(r => !r)) invalid();
    // Long rule lists may stop after ten titles. Only a community-published
    // pointer to its own guidelines can stand in for an incomplete list.
    const guidance = rules.length === Number(expected[1]) ? rules.join(' | ') :
        sidebarGuidance(name, identity.description, true);
    if (!guidance) invalid();
    const icon = '/img/sr/' + name.toLowerCase() + '.png';
    const data = publicFields(name, {
        subreddit_id: identity.name, display_name: name, created_at: created.toISOString(),
        subscribers: Number(match[1].replaceAll(',', '')), description, rules: guidance,
        icon_img: $('img').toArray().some(el => $(el).attr('src') === icon) ? origin + icon : null
    });
    return { data, time };
}

async function readDaily(identity, proxy) {
    if (!/^[a-z0-9_]{2,21}$/i.test(identity.display_name)) invalid();
    const { data, headers, status } = await axios.get(origin + '/r/' + identity.display_name + '/', {
        httpsAgent: agentFor(proxy), proxy: false, maxRedirects: 0, maxContentLength: 512 * 1024,
        headers: { Accept: 'text/html' }, responseType: 'text', signal: AbortSignal.timeout(6000),
        validateStatus: code => code === 200 || code === 404
    });
    if (status === 404) return null;
    if (!headers['content-type']?.includes('text/html') || typeof data !== 'string') invalid();
    return data;
}

module.exports = { readDaily, dailyProfile };
