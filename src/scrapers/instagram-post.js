const cheerio = require('cheerio');

function parseShortcode(value) {
    if (typeof value !== 'string') return;
    const input = value.trim();
    if (/^[\w-]{1,32}$/.test(input)) return input;
    return input.match(/^https?:\/\/(?:(?:www|m)\.)?instagram\.com\/(?:[\w.]+\/)?(?:p|reels?|tv)\/([\w-]{1,32})\/?(?:[?#].*)?$/i)?.[1];
}

function mediaFile(item) {
    return typeof item?.id === 'string' && /^\d+$/.test(item.id) &&
        typeof item.display_url === 'string' && item.display_url.startsWith('https://') &&
        (item.is_video === false || (item.is_video === true &&
            typeof item.video_url === 'string' && item.video_url.startsWith('https://')));
}

function validPost(media, shortcode) {
    if (!mediaFile(media) || media.shortcode !== shortcode || media.owner?.is_private === true ||
        typeof media.owner?.username !== 'string' || !media.owner.username ||
        !Array.isArray(media.edge_media_to_caption?.edges)) return false;
    const children = media.edge_sidecar_to_children?.edges;
    if (children || media.__typename?.endsWith('Sidecar')) {
        return Array.isArray(children) && children.length > 0 &&
            children.every(edge => mediaFile(edge?.node)) &&
            new Set(children.map(edge => edge.node.id)).size === children.length;
    }
    return true;
}

function normalize(media, trim) {
    const result = { ...media };
    if (media.__typename?.startsWith('Graph')) {
        result.__typename = 'XDT' + media.__typename;
        result.__isXDTGraphMediaInterface = result.__typename;
    }
    if (media.edge_liked_by) result.edge_media_preview_like = media.edge_liked_by;
    if (media.edge_media_to_comment) result.edge_media_to_parent_comment = media.edge_media_to_comment;
    if (media.edge_sidecar_to_children) {
        result.edge_sidecar_to_children = {
            edges: media.edge_sidecar_to_children.edges.map(({ node }) => ({ node: normalize(node, trim) }))
        };
    }
    if (trim) {
        for (const field of ['display_resources', 'thumbnail_resources', 'clips_music_attribution_info',
            'edge_liked_by', 'edge_media_to_comment', 'accessibility_caption']) delete result[field];
    }
    return result;
}

function parseEmbed(html, shortcode, trim) {
    const $ = cheerio.load(html);
    for (const script of $('script')) {
        const text = $(script).text();
        if (!text.includes('shortcode_media')) continue;
        // Read only the JSON argument. Never evaluate script from a public page.
        const start = text.indexOf('s.handle(');
        const end = text.indexOf(');requireLazy', start);
        if (start < 0 || end < 0) continue;
        try {
            const envelope = JSON.parse(text.slice(start + 's.handle('.length, end));
            for (const [module, method, , args] of envelope.require) {
                if (module !== 'PolarisEmbedSimple' || method !== 'init') continue;
                const { context, gql_data } = JSON.parse(args[0].contextJSON);
                if (context?.shortcode !== shortcode || context.copyright_blocked !== false) continue;
                const media = gql_data?.shortcode_media;
                if (validPost(media, shortcode)) return { xdt_shortcode_media: normalize(media, trim) };
            }
        } catch {
            // A partial embed is not a billable result.
        }
    }
}

module.exports = { parseShortcode, parseEmbed, validPost };
