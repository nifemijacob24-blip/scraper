const axios = require('axios');
const { Agent } = require('node:https');

const httpsAgent = new Agent({ rejectUnauthorized: true, keepAlive: true, maxFreeSockets: 2 });

function keySetting(env = process.env) {
    return env.GETANYAPI_KEY?.trim() ? 'GETANYAPI_KEY' : 'ANYAPI_KEY';
}

function apiKey(env = process.env) {
    return env[keySetting(env)]?.trim();
}

function check(value) {
    if (!value) throw Object.assign(Error('Incomplete response'), { statusCode: 502 });
}

// One deadline for the whole operation, including dependent lookups.
function session(key) {
    const start = performance.now();
    const signal = AbortSignal.timeout(9700);
    let replayed = true;
    function deadline() {
        if (signal.aborted || performance.now() - start >= 10000) {
            throw Object.assign(Error('Lookup timed out'), { statusCode: 504 });
        }
    }
    async function run(operation, params) {
        deadline();
        check(key && /^[a-z_]+\.[a-z_]+$/.test(operation));
        const input = Object.fromEntries(Object.entries(params).filter(([, v]) => v != null));
        let response;
        try {
            response = await axios.post('https://api.getanyapi.com/v1/run/' + operation, input, {
                headers: { Authorization: 'Bearer ' + key, Accept: 'application/json' },
                signal, httpsAgent, proxy: false, maxRedirects: 0, maxContentLength: 6 * 1024 * 1024
            });
        } catch (error) {
            const status = error.response?.status;
            const timeout = signal.aborted || ['ETIMEDOUT', 'ECONNABORTED', 'ERR_CANCELED'].includes(error.code);
            const statusCode = timeout || status === 504 ? 504 : status === 429 ? 429 :
                input.cursor && [400, 422].includes(status) ? 400 : 502;
            throw Object.assign(Error('Lookup unavailable'), { statusCode });
        }
        deadline();
        const payload = response.data;
        const output = payload?.output;
        check(!payload?.error && payload?.success !== false && output && !output.error);
        if (output.found === false && output.data === null && output.reason === 'not_found') {
            throw Object.assign(Error('Unavailable'), { statusCode: 404 });
        }
        const data = output.data;
        check(output.found === true && data && typeof data === 'object' && !Array.isArray(data) && !data.error);
        replayed &&= payload.replayed === true;
        if (data.nextCursor != null) {
            check(typeof data.nextCursor === 'string' && data.nextCursor.trim() && data.nextCursor.length <= 8192 &&
                !/[\x00-\x1f\x7f]/.test(data.nextCursor) && data.nextCursor !== input.cursor);
        }
        return data;
    }
    function finish(raw) {
        deadline();
        return { ...raw, cached: replayed, success: true };
    }
    return { run, finish, deadline };
}

module.exports = { session, check, keySetting, apiKey };
