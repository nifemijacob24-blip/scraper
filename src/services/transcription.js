// src/services/transcription.js
const { OpenAI, toFile } = require('openai');

let openai;

async function transcribeVideoBuffer(videoBuffer) {
    try {
        openai ??= new OpenAI({ apiKey: process.env.OPENAI_API_KEY, timeout: 35000, maxRetries: 0 });
        const file = await toFile(videoBuffer, 'video.mp4');

        const response = await openai.audio.transcriptions.create({
            file: file,
            model: 'whisper-1',
            response_format: 'text'
        });

        // If the video is just music or silent, Whisper sometimes returns empty or "[Music]"
        if (!response || response.trim() === "" || /^\s*\[music\]\s*$/i.test(response)) {
            return null;
        }

        return response.trim();
    } catch {
        throw new Error("Failed to transcribe video using AI.");
    }
}

module.exports = { transcribeVideoBuffer };
