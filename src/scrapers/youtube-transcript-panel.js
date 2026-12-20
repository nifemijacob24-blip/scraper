const axios = require('axios');
const { find, text } = require('./youtube');
const { embedded } = require('./youtube-video');

// The public description's Show transcript button can open its own panel or
// switch the timeline panel to transcripts. Only follow the transcript button.
const PANEL = 'PAmodern_transcript_view';
function invalid() { throw Error('Incomplete public transcript panel'); }

function panelAction(html, id) {
    const data = embedded(html, 'ytInitialData');
    if (data?.currentVideoEndpoint?.watchEndpoint?.videoId !== id) invalid();
    const section = find(data.engagementPanels, 'videoDescriptionTranscriptSectionRenderer');
    const button = section?.primaryButton?.buttonRenderer;
    if (!button || button.isDisabled || text(button.text) !== 'Show transcript') invalid();
    const command = find(button.command, 'showEngagementPanelEndpoint') ||
        find(button.command, 'updateEngagementPanelContentCommand');
    const panelId = (command?.identifier ?? command?.contentSourcePanelIdentifier)?.tag;
    const params = command?.globalConfiguration?.params;
    const clientVersion = html.match(/"INNERTUBE_CLIENT_VERSION":"([\d.]{1,50})"/)?.[1];
    if (panelId !== PANEL || typeof params !== 'string' || !params || params.length > 2048 || !clientVersion) invalid();
    return { context: { client: { hl: 'en', gl: 'US', clientName: 'WEB', clientVersion } }, panelId, params };
}

// Some public panels omit the language label. Require several distinct
// common words and a clear lead. Leave regional and uncertain matches to
// labelled caption tracks or the managed fallback.
const words = {
    en: 'the and this that you your they there have with what when from was about would just like are know',
    es: 'que los las una como pero para por del con muy cuando porque tiene esto hay está más todo también',
    fr: 'les des une que pour avec dans vous nous est pas qui sur sont comme mais cette aux avoir tout',
    de: 'die das der und mit den von nicht ein ist eine sie auch wir ich haben sich für wie auf',
    pt: 'que uma não com para por mais como são isso você tem dos das então muito também está gente quando',
    it: 'che una dei gli non con per sono della questo come quando hanno anche più nella perché tutto quello alla'
};
const lexicons = Object.entries(words).map(([code, list]) => [code, list.split(' ')]);

function panelLanguage(transcript, requested) {
    const sample = transcript.slice(0, 100).map(s => s.text).join(' ').slice(0, 12000);
    const terms = new Set(sample.toLowerCase().match(/\p{L}+/gu));
    const scores = lexicons.map(([code, list]) => ({ code, score: list.filter(w => terms.has(w)).length }))
        .sort((a, b) => b.score - a.score);
    const [first, second] = scores;
    if (first.score < 6 || first.score - second.score < 4 || (requested && requested !== first.code)) invalid();
    return new Intl.DisplayNames('en', { type: 'language' }).of(first.code);
}

function parsePanel(data, target) {
    const panel = data?.content?.engagementPanelSectionListRenderer;
    const list = panel?.content?.sectionListRenderer;
    const sections = list?.contents;
    const sync = find(data?.frameworkUpdates, 'timedMarkersListSyncEntity')?.timedListData?.sections;
    if (panel?.identifier?.tag !== PANEL || !Array.isArray(sections) || !sections.length ||
        !Array.isArray(sync) || sync.length !== sections.length || list.continuations?.length) invalid();
    const transcript = [];
    let base = 0;
    for (const [i, section] of sections.entries()) {
        const group = section.itemSectionRenderer;
        const timings = sync[i]?.timedSyncDataList;
        const rows = group?.contents ?? [];
        if (!group?.sectionIdentifier || group.sectionIdentifier !== sync[i]?.sectionId ||
            !Array.isArray(rows) || group.continuations?.length ||
            !Array.isArray(timings)) invalid();
        // A chapter heading has its own sync entry but no caption end time.
        const offset = timings.length - rows.length;
        const heading = group.header?.macroMarkersPanelItemViewModel;
        if (offset === 1) {
            if (heading?.index !== base || timings[0].endTimeMs != null) invalid();
        } else if (offset !== 0 || !rows.length || heading) invalid();
        for (const [j, row] of rows.entries()) {
            const item = row.macroMarkersPanelItemViewModel;
            const parts = item?.item?.timelineItemViewModel?.contentItems;
            const watch = item?.onTap?.innertubeCommand?.watchEndpoint;
            const index = j + offset;
            const time = timings[index];
            if (item?.panelId !== PANEL || item.index !== base + index || watch?.videoId !== target.id ||
                !Number.isFinite(watch.startTimeSeconds) ||
                Math.round(watch.startTimeSeconds * 1000) !== Number(time.videoTimeMs) ||
                !Array.isArray(parts) || parts.length !== 1) invalid();
            const value = parts[0].transcriptSegmentViewModel?.simpleText;
            if (typeof value !== 'string' || !value.trim()) invalid();
            transcript.push({ text: value, startMs: time.videoTimeMs, endMs: time.endTimeMs });
        }
        base += timings.length;
    }
    return { videoId: target.id, type: target.short ? 'short' : 'video',
        language: panelLanguage(transcript, target.language), transcript };
}

async function readPanel(html, target, options) {
    const body = panelAction(html, target.id);
    const { data } = await axios.post('https://www.youtube.com/youtubei/v1/get_panel', body,
        { ...options, maxContentLength: 2 * 1024 * 1024 });
    return parsePanel(data, target);
}

module.exports = { readPanel, parsePanel };
