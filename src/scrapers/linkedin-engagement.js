function requireValid(ok) {
    if (!ok) throw Error('Invalid engagement result');
}

const text = v => typeof v === 'string' && v.trim().length > 0;
const count = v => Number.isSafeInteger(v) && v >= 0;

// Only expose documented scalar fields, including IDs in their original string form.
function fields(row, names) {
    requireValid(row && typeof row === 'object' && !Array.isArray(row));
    const result = {};
    for (const name of names.split(' ')) {
        if (!Object.hasOwn(row, name)) continue;
        const value = row[name];
        requireValid(value == null || typeof value === 'string');
        result[name] = value;
    }
    return result;
}

function comment(row, reply) {
    requireValid(text(row.id) && typeof row.commentary === 'string');
    const data = fields(row, reply ? 'id commentary url postId' : 'id commentary url');
    if (row.actor != null) data.actor = fields(row.actor, 'id name image linkedinUrl position type');
    if (row.createdUtc != null) {
        requireValid(Number.isFinite(row.createdUtc) && row.createdUtc >= 0);
        data.createdUtc = row.createdUtc;
    }
    for (const key of reply ? ['edited'] : ['edited', 'pinned']) {
        if (row[key] != null) {
            requireValid(typeof row[key] === 'boolean');
            data[key] = row[key];
        }
    }
    if (row.engagement != null) {
        const stats = row.engagement;
        data.engagement = {};
        for (const key of reply ? ['likes'] : ['likes', 'comments']) {
            if (stats[key] != null) {
                requireValid(count(stats[key]));
                data.engagement[key] = stats[key];
            }
        }
        if (reply && stats.reactions != null) data.engagement.reactions = stats.reactions.map(r => {
            requireValid(count(r.count) && text(r.type));
            return { type: r.type, count: r.count };
        });
    }
    if (reply && row.contentAnnotations != null) {
        data.contentAnnotations = row.contentAnnotations.map(a => {
            const result = fields(a, 'hyperlink profileFirstName profileHandle profileId profileLastName profileUrl textLink type');
            for (const key of ['start', 'length']) {
                if (a[key] != null) {
                    requireValid(count(a[key]));
                    result[key] = a[key];
                }
            }
            return result;
        });
    }
    return data;
}

function employee(row, target, seen) {
    const data = fields(row, 'url handle name firstName lastName image jobTitle companyId companyUrl city country countryCode location');
    const match = /^https:\/\/(?:[a-z]{2,3}\.)?linkedin\.com\/in\/([^/?#\s\\]+)\/?(?:[?#].*)?$/i.exec(data.url);
    requireValid(match);
    const handle = decodeURIComponent(match[1]).toLowerCase();
    requireValid(!/[\/\\]/.test(handle) && !seen.has(handle) && !['.', '..'].includes(handle));
    seen.add(handle);
    if (data.handle) requireValid(decodeURIComponent(data.handle).toLowerCase() === handle);
    if (target.company.startsWith('https://www.linkedin.com/company/')) {
        const slug = decodeURIComponent(new URL(target.company).pathname.split('/')[2]).toLowerCase();
        if (/^\d+$/.test(slug) && data.companyId) requireValid(slug === data.companyId);
        if (!/^\d+$/.test(slug) && data.companyUrl) {
            const company = /^https:\/\/(?:[a-z]{2,3}\.)?linkedin\.com\/company\/([^/?#]+)\/?(?:[?#].*)?$/i.exec(data.companyUrl);
            requireValid(company && decodeURIComponent(company[1]).toLowerCase() === slug);
        }
    }
    if (row.createdUtc != null) {
        requireValid(Number.isFinite(row.createdUtc) && row.createdUtc >= 0);
        data.createdUtc = row.createdUtc;
    }
    for (const key of ['creator', 'influencer', 'openToWork', 'premium']) {
        if (row[key] != null) {
            requireValid(typeof row[key] === 'boolean');
            data[key] = row[key];
        }
    }
    return data;
}

function normalize(operation, raw, target) {
    const output = raw?.output;
    requireValid(!raw?.error && raw?.success !== false && typeof output?.found === 'boolean');
    if (!output.found && output.data === null) throw Object.assign(Error('Unavailable'), { statusCode: 404 });
    const page = output.data;
    const reactions = operation.endsWith('_reactions');
    const reply = operation === 'comment_replies';
    const paged = operation === 'comment_reactions';
    requireValid(output.found && Array.isArray(page?.items) && page.items.length > 0 &&
        page.items.length <= (target.limit ?? (reply ? 10 : 100)));
    const seen = new Set();
    if (operation === 'company_employees') {
        const items = page.items.map(row => employee(row, target, seen));
        return { data: { items }, cached: raw.replayed === true || raw.cached === true };
    }
    const url = new URL(target.url);
    const urn = url.searchParams.get('commentUrn');
    const post = /(?:-|:)(activity|share|ugcPost)[-:](\d+)(?:-[\w-]+)?$/.exec(url.pathname);
    requireValid(post);
    const items = page.items.map(row => {
        if (row.postId != null) {
            requireValid(text(row.postId) && [post[2], post[1] + ':' + post[2],
                'urn:li:' + post[1] + ':' + post[2]].includes(row.postId));
        }
        if (row.commentUrn != null) requireValid(row.commentUrn === urn);
        if (row.id != null) {
            requireValid(text(row.id) && !seen.has(row.id));
            seen.add(row.id);
        }
        if (!reactions) return comment(row, reply);
        requireValid(text(row.reactionType) && text(row.actor?.name));
        return { ...fields(row, paged ? 'id commentUrn reactionType' : 'id postId reactionType'),
            actor: fields(row.actor, paged ? 'id name linkedinUrl position image' : 'id name linkedinUrl position pictureUrl') };
    });
    const data = { items };
    if (paged) {
        requireValid(page.page == null || page.page === target.page);
        data.page = target.page;
        if (page.totalPages != null) {
            requireValid(count(page.totalPages) && page.totalPages >= target.page);
            data.totalPages = page.totalPages;
        }
        if (page.totalResults != null) {
            requireValid(count(page.totalResults) && page.totalResults >= items.length);
            data.totalResults = page.totalResults;
        }
    }
    return { data, cached: raw.replayed === true || raw.cached === true };
}

module.exports = { normalize };
