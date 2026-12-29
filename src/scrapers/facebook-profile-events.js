const { validate, result, id, count, facebook } = require('./facebook-public');
const { validCursor } = require('./facebook-group-posts');

function normalize(raw, target) {
    validate(raw, false);
    const cursor = raw.cursor ?? null;
    if (!Array.isArray(raw.events) || (raw.total_count != null && (!count(raw.total_count) || raw.total_count < raw.events.length)) ||
        typeof raw.has_next_page !== 'boolean' || (raw.has_next_page && (!raw.events.length || !validCursor(cursor))) ||
        (cursor !== null && (!validCursor(cursor) || cursor === target.cursor)) ||
        (!raw.events.length && (raw.message || (!target.cursor && raw.total_count !== 0)))) throw Error('Invalid events page');
    const seen = new Set();
    for (const event of raw.events) {
        if (!id(event?.id) || seen.has(event.id) || !facebook(event.url) ||
            new URL(event.url).pathname.replace(/\/$/, '') !== '/events/' + event.id ||
            typeof event.name !== 'string' || !event.name.trim() || !count(event.start_timestamp) || !event.start_timestamp) {
            throw Error('Invalid event');
        }
        seen.add(event.id);
    }
    const events = raw.events.map(event => ({
        id: event.id || "",
        name: event.name || "",
        url: event.url || "",
        timing: {
            day_time_sentence: event.day_time_sentence || "",
            start_timestamp: event.start_timestamp || null,
            is_past: event.is_past ?? null,
            is_happening_now: event.is_happening_now ?? null
        },
        status: {
            is_canceled: event.is_canceled ?? null,
            is_online: event.is_online_or_detected_online ?? null,
            event_kind: event.event_kind || "UNKNOWN"
        },
        creator: event.event_creator ? {
            id: event.event_creator.id || "",
            name: event.event_creator.name || "",
            url: event.event_creator.url || ""
        } : null,
        place: event.event_place ? {
            id: event.event_place.id || "",
            name: event.event_place.contextual_name || "",
            city: event.event_place.location?.reverse_geocode?.city || null
        } : null,
        media: {
            cover_photo: event.gif_cover_photo || null,
            cover_video: event.cover_video || null
        }
    }));
    return result(raw, { url: target.url, cursor: raw.has_next_page ? cursor : null,
        has_next_page: raw.has_next_page, total_count: raw.total_count ?? null, events_returned: events.length, events }, false);
}

module.exports = { normalize };
