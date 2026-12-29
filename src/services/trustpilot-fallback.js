const axios = require('axios');
const { Agent } = require('node:https');

// Keep certificate verification enabled even if a legacy scraper changes the
// process default. The two API keys must only go to their respective hosts.
const httpsAgent = new Agent({ rejectUnauthorized: true, keepAlive: true, maxFreeSockets: 2 });

async function request(kind, target, key) {
    const config = { httpsAgent, proxy: false, maxRedirects: 0, maxContentLength: 4 * 1024 * 1024,
        signal: AbortSignal.timeout(9800), headers: { Accept: 'application/json' } };
    if (kind === 'search') {
        config.headers['x-api-key'] = key;
        config.params = { query: target.query };
        const { data } = await axios.get('https://www.socialcrawl.dev/v1/trustpilot/business-search', config);
        return data;
    }

    const sortBy = target.sort === 'recency' ? 'recent' : target.sort;
    const input = { company: target.domain, limit: target.limit, sortBy };
    if (target.stars) input.stars = target.stars;
    config.headers.Authorization = 'Bearer ' + key;
    const { data } = await axios.post('https://api.getanyapi.com/v1/run/trustpilot.reviews', input, config)
        .catch(error => {
            // A missing company is reported in output.found, not a missing operation.
            if (error.response?.status === 404) throw Error('Unknown operation');
            throw error;
        });
    return data;
}

module.exports = { request };
