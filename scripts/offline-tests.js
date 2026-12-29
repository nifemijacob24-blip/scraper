// Test workers use injected fixtures. Never pass deployment secrets to them.
for (const key of Object.keys(process.env)) {
    if (/(?:API_KEY|API_TOKEN|WEBHOOK_URL|PROXY_URL)$/.test(key)) delete process.env[key];
}

// Keep local Express tests working while denying unmocked outbound sockets.
const { Socket } = require('node:net');
const connect = Socket.prototype.connect;
Socket.prototype.connect = function (...args) {
    const first = Array.isArray(args[0]) ? args[0][0] : args[0];
    const host = typeof first === 'object' ? first.host : typeof args[1] === 'string' ? args[1] : undefined;
    if (host && !['localhost', '127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(host)) {
        throw Error('Offline test attempted an external connection. Mock the provider.');
    }
    return connect.apply(this, args);
};
