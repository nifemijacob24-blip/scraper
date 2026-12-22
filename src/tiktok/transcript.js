const { endpoint, getTranscript } = require('../services/tiktok-transcript');
const { videoTarget } = require('./video-url');
const { searchHandler } = require('./search');

function transcriptTarget({ url, language, use_ai_as_fallback = 'false', cache_max_age }) {
    const video = videoTarget(url);
    if (language !== undefined && (typeof language !== 'string' || !/^[a-z]{2}$/i.test(language))) {
        throw Error('Set language to a two-letter language code such as en, es or fr.');
    }
    if (!['true', 'false'].includes(use_ai_as_fallback)) throw Error('Set use_ai_as_fallback to true or false.');
    if (cache_max_age !== undefined) throw Error('TikTok transcripts require fresh results. Omit cache_max_age.');
    return { ...video, language: language?.toLowerCase(), use_ai_as_fallback };
}

function transcript(options) {
    return searchHandler({ endpoint, searchTarget: transcriptTarget, defaultLookup: getTranscript,
        logParams: ({ language, use_ai_as_fallback }) => ({ language, use_ai_as_fallback }) }, options);
}

module.exports = { transcript, transcriptTarget };
