const { id, validate, result } = require('./facebook-public');

function optionalText(value) {
    if (value != null && typeof value !== 'string') throw Error('Invalid location text');
    return value ?? '';
}

function location(item) {
    if (!optionalText(item?.name).trim() || !id(item.page_id) ||
        !Number.isFinite(item.latitude) || Math.abs(item.latitude) > 90 ||
        !Number.isFinite(item.longitude) || Math.abs(item.longitude) > 180) {
        throw Error('Invalid location');
    }
    const lines = item.multi_line_address ?? [];
    if (!Array.isArray(lines) || lines.some(line => typeof line !== 'string')) throw Error('Invalid address');
    return {
        name: item.name, subtitle: optionalText(item.subtitle), page_id: item.page_id,
        latitude: item.latitude, longitude: item.longitude, city: optionalText(item.city),
        postal_code: optionalText(item.postal_code), multi_line_address: lines
    };
}

function normalize(raw, { query }) {
    validate(raw, false);
    if ((raw.query !== undefined && raw.query !== query) || !Array.isArray(raw.locations) ||
        raw.errors?.length || (!raw.locations.length && (raw.message || raw.total_count > 0))) {
        throw Error('Invalid location search');
    }
    return result(raw, { query, locations: raw.locations.map(location) }, false);
}

module.exports = { normalize };
