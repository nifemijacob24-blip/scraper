// Every endpoint has its own keys and TTL policy, but shares one process budget.
// Keep JSON bytes instead of retaining upstream object graphs and backing strings.
function createCachePool(maxBytes, maxEntries) {
    const lru = new Set();
    let used = 0;

    function remove(entry) {
        if (!entry) return false;
        entry.index.delete(entry.key);
        lru.delete(entry);
        used -= entry.bytes;
        return true;
    }

    return function createResultCache(limit, entryLimit) {
        const index = new Map();
        return {
            // Snapshot keys because reads update the eviction order.
            keys() { return Array.from(index.keys()); },
            get(key) {
                const entry = index.get(key);
                if (!entry) return;
                index.delete(key);
                index.set(key, entry);
                lru.delete(entry);
                lru.add(entry);
                return { time: entry.time, data: JSON.parse(entry.payload.toString('utf8')) };
            },
            delete(key) { return remove(index.get(key)); },
            set(key, { time, data }) {
                let json;
                try { json = JSON.stringify(data); }
                catch { return false; }
                if (json === undefined) return false;
                const size = Buffer.byteLength(json);
                const bytes = size + Buffer.byteLength(String(key));
                if (size > entryLimit || bytes > maxBytes) return false;
                remove(index.get(key));
                if (index.size >= limit) remove(index.values().next().value);
                while (lru.size >= maxEntries || used + bytes > maxBytes) remove(lru.values().next().value);
                const entry = { index, key, time, bytes, payload: Buffer.from(json) };
                index.set(key, entry);
                lru.add(entry);
                used += bytes;
                return true;
            }
        };
    };
}

const createResultCache = createCachePool(64 * 1024 * 1024, 4096);
module.exports = { createCachePool, createResultCache };
