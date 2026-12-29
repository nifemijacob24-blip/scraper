const axios = require('axios');
const { createSearch } = require('./tiktok-search');
const { normalize } = require('../scrapers/linkedin-engagement');

const price = operation => operation === 'company_employees' ? 10 : 5;

function createEngagement(operation, endpoint, options) {
    const parameters = ({ url, page, limit, postedLimit, company, jobTitle }) =>
        Object.fromEntries(Object.entries({ url, page, limit, postedLimit, company, jobTitle })
            .filter(([, v]) => v !== undefined));

    async function request(target, key) {
        const { data } = await axios.post('https://api.getanyapi.com/v1/run/linkedin.' + operation,
            parameters(target), {
                headers: { Authorization: 'Bearer ' + key, Accept: 'application/json' },
                proxy: false, maxRedirects: 0, maxContentLength: 4 * 1024 * 1024,
                signal: AbortSignal.timeout(9800)
            }).catch(error => {
                // HTTP 404 means an unknown API operation. Missing targets use output.found.
                if (error.response?.status === 404) throw Error('Unknown operation');
                throw error;
            });
        return data;
    }

    return createSearch({ endpoint, parameters, request, freshCost: () => price(operation), platform: 'LinkedIn',
        provider: 'GetAnyAPI', keySetting: 'GETANYAPI_KEY', label: 'LinkedIn ' + operation.replace('_', ' '),
        normalize: (raw, target) => normalize(operation, raw, target)
    }, options);
}

module.exports = { createEngagement, price };
