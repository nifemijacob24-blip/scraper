const axios = require('axios');
const { endpoint, anyApiResult } = require('../scrapers/amazon');

async function fetchAmazon(target, key) {
    const config = { proxy: false, signal: AbortSignal.timeout(9700), maxRedirects: 0, maxContentLength: 4 * 1024 * 1024 };
    if (target.url) {
        const { data } = await axios.get('https://api.scrapecreators.com/v1/amazon/shop', {
            ...config, params: { url: target.url }, headers: { 'x-api-key': key, Accept: 'application/json' }
        });
        if (data?.success !== true) throw Error('Amazon request failed');
        return data;
    }

    const operation = target.asin ? 'product' : 'search';
    const input = { url: endpoint(target) };
    if (!target.asin) input.limit = 20;
    const { data } = await axios.post('https://api.getanyapi.com/v1/run/amazon.' + operation, input, {
        ...config, headers: { Authorization: 'Bearer ' + key, Accept: 'application/json' }
    }).catch(error => {
        // HTTP 404 describes the operation. Only output.found confirms a missing item.
        if ([400, 404, 422].includes(error.response?.status)) throw Error('Amazon operation unavailable');
        throw error;
    });
    return anyApiResult(data, target);
}

module.exports = { fetchAmazon };
