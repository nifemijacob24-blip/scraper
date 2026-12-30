const { createProxyRoutes, backupSettings } = require('./instagram-basic-profile');
const { ProfileBusyError } = require('./instagram-capacity');

function proxyLookup({ env, now, read, normalize, run = task => task(), eligible = () => true, preferred = 'Rayobyte' }) {
    const { backup, backupName } = backupSettings(env);
    // Shared by TikTok, LinkedIn, Facebook and Twitter.
    const routes = createProxyRoutes(env.PROXY_URL?.trim(), backup, backupName, preferred).filter(route => route.proxy);

    return async function publicLookup(target, warn, { allowedProxies, onShell } = {}) {
        if (!eligible(target)) return;
        for (const route of routes) {
            if (route.resumeAt > now() || (allowedProxies && !allowedProxies.has(route.proxy))) continue;
            let start;
            try {
                const result = await run(async () => {
                    start = performance.now();
                    const raw = await read(target, route.proxy);
                    if (raw === null && onShell) return null;
                    const result = normalize(raw, target, true);
                    if (performance.now() - start > 10000) throw Object.assign(Error('Timeout'), { statusCode: 504 });
                    return result;
                });
                route.failures = route.resumeAt = 0;
                if (result === null && onShell) {
                    onShell(route.proxy);
                    continue;
                }
                return result;
            } catch (error) {
                if (error instanceof ProfileBusyError || error.statusCode === 404) throw error;
                warn(route.name, error, start === undefined ? undefined : Math.round(performance.now() - start));
                if (++route.failures >= 3) {
                    route.failures = 0;
                    route.resumeAt = now() + 300000;
                }
            }
        }
    };
}

module.exports = { proxyLookup };
