const express = require('express');
const { searchHandler } = require('../tiktok/search');
const { postUrl } = require('../scrapers/linkedin-post');
const { createEngagement, price } = require('../services/linkedin-engagement');

const operations = {
    company_employees: 'Use only company, jobTitle and limit for company employees.',
    post_comments: 'Use only url, limit and postedLimit for post comments.',
    post_reactions: 'Use only url and limit for post reactions.',
    comment_reactions: 'Use only url and page for comment reactions.',
    comment_replies: 'Omit unsupported parameters. This endpoint accepts only url.'
};

function integer(value, fallback, max, message) {
    if (value === undefined) return fallback;
    if (typeof value !== 'string' || !/^[1-9]\d*$/.test(value) ||
        !Number.isSafeInteger(Number(value)) || Number(value) > max) throw Error(message);
    return Number(value);
}

function targetFor(operation, query) {
    if (operation === 'company_employees') {
        const invalid = 'Provide a company name or LinkedIn company URL in company.';
        let company = typeof query.company === 'string' ? query.company.trim() : '';
        if (!company || /[\x00-\x1f]/.test(company)) throw Error(invalid);
        if (/^(?:[a-z]+:|\/\/)|linkedin\.com\//i.test(company)) {
            if (!/^https?:\/\/(?:(?:www|[a-z]{2})\.)?linkedin\.com\/company\/[^/\\?#\s]+\/?(?:[?#].*)?$/i.test(company)) throw Error(invalid);
            const path = new URL(company).pathname.replace(/\/$/, '');
            if (!path.startsWith('/company/') || /%2f|%5c/i.test(path)) throw Error(invalid);
            company = 'https://www.linkedin.com' + path;
        }
        const body = { company, limit: integer(query.limit, 10, 10, 'Set limit to a whole number from 1 to 10.') };
        if (query.jobTitle !== undefined) {
            if (typeof query.jobTitle !== 'string' || !query.jobTitle.trim()) throw Error('Set jobTitle to a non-empty title or expression such as CEO OR CTO.');
            body.jobTitle = query.jobTitle.trim();
        }
        if (Object.keys(query).some(key => !Object.hasOwn(body, key))) throw Error(operations[operation]);
        return body;
    }
    const comment = operation.startsWith('comment_');
    const invalid = comment ? 'Provide a LinkedIn comment link in url with dashCommentUrn. URL-encode the entire link.' : 'Provide a LinkedIn post URL in url using /posts/ or /feed/update/.';
    if (query.cache_max_age !== undefined) throw Error('LinkedIn comments and reactions require fresh results. Omit cache_max_age.');
    const url = postUrl(query.url);
    if (!url || url.includes('/pulse/')) throw Error(invalid);
    const params = new URL(query.url).searchParams;
    const body = { url };
    if (comment) {
        const post = /\/feed\/update\/urn:li:((?:activity|share|ugcPost):\d+)$/.exec(url);
        const dash = params.get('dashCommentUrn');
        const match = /^urn:li:fsd_comment:\(([1-9]\d{0,19}),urn:li:((?:activity|share|ugcPost):\d+)\)$/.exec(dash);
        if (!post || !match || match[2] !== post[1] || params.getAll('dashCommentUrn').length !== 1 ||
            params.getAll('commentUrn').length > 1) throw Error(invalid);
        const urn = 'urn:li:comment:(' + post[1] + ',' + match[1] + ')';
        if (params.has('commentUrn') && params.get('commentUrn') !== urn) throw Error(invalid);
        // A reply link resolves to its parent thread for the replies endpoint.
        body.url += '?' + new URLSearchParams({ commentUrn: urn, dashCommentUrn: dash });
        if (operation === 'comment_reactions') {
            if (params.has('replyUrn') || params.has('dashReplyUrn')) throw Error('Use a top-level comment link for reactions. Reply links are unsupported.');
            body.page = integer(query.page, 1, Number.MAX_SAFE_INTEGER, 'Set page to a positive whole number starting at 1.');
        }
    } else {
        if (['commentUrn', 'dashCommentUrn', 'replyUrn', 'dashReplyUrn'].some(k => params.has(k))) throw Error(invalid);
        body.limit = integer(query.limit, 100, 100, 'Set limit to a whole number from 1 to 100.');
        if (operation === 'post_comments') {
            body.postedLimit = query.postedLimit ?? 'any';
            if (!['any', '24h', 'week', 'month', '3months', '6months', 'year'].includes(body.postedLimit)) {
                throw Error('Set postedLimit to any, 24h, week, month, 3months, 6months or year.');
            }
        }
    }
    if (Object.keys(query).some(key => !Object.hasOwn(body, key))) throw Error(operations[operation]);
    return body;
}

function engagementRoutes({ serviceOptions, ...options }) {
    const router = express.Router();
    for (const operation of Object.keys(operations)) {
        const path = '/' + operation.replace('_', '/');
        const endpoint = '/v1/linkedin' + path;
        router.get(path, searchHandler({ endpoint, searchTarget: query => targetFor(operation, query),
            defaultLookup: createEngagement(operation, endpoint, serviceOptions), freshCost: () => price(operation),
            logParams: ({ page, limit, postedLimit }) => ({ page, limit, postedLimit }) }, options));
    }
    return router;
}

module.exports = { engagementRoutes, targetFor };
