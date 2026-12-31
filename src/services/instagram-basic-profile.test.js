const test = require('node:test');
const assert = require('node:assert/strict');
const { createLookup, basicProfileProxy } = require('./instagram-basic-profile');
const { ProfileBusyError } = require('./instagram-capacity');
const { createProfileDebit } = require('./instagram-profile-credits');
const user = { pk: '314216', username: 'zuck', full_name: 'Mark', is_private: false, profile_pic_url: 'https://example.org/photo' };

test('basic profile override changes only the Decodo gateway port', () => {
    const url = 'http://fixture:pass%40word@gate.decodo.com:10001';
    assert.equal(basicProfileProxy(url, '7000'), 'http://fixture:pass%40word@gate.decodo.com:7000/');
    for (const port of [undefined, '', '7000bad', '0', '65536']) {
        assert.equal(basicProfileProxy(url, port), url);
    }
    const other = 'http://proxy.example.org:10001';
    assert.equal(basicProfileProxy(other, '7000'), other);
    assert.equal(basicProfileProxy(undefined, '7000'), undefined);
});

test('direct result, concurrent request and subsequent cache hit', async () => {
    let calls = 0;
    const lookup = createLookup(async () => { calls++; return user; }, assert.fail);
    const read = () => lookup(user.pk, '7d');
    const results = await Promise.all([read(), read()]);
    assert.deepEqual(results[0], { ...user, credits_charged: 1 });
    assert.equal(results[1].credits_charged, 0);
    assert.equal((await lookup(user.pk, '1d')).credits_charged, 0);
    assert.equal(calls, 1);
});

test('provider cache hits retain their original freshness', async () => {
    let calls = 0;
    const lookup = createLookup(async () => {
        calls++;
        if (calls === 1) throw Error('timeout');
        if (calls === 2) return { ...user, pk: '99' };
        return { message: 'unavailable' };
    }, async (id, age) => {
        assert.equal(id, user.pk);
        assert.equal(age, '3d');
        return { ...user, credits_remaining: 500, credits_charged: 0 };
    }, async () => null);
    for (let i = 0; i < 4; i++) {
        assert.deepEqual(await lookup(user.pk, '3d'), { ...user, credits_charged: 0 });
    }
    assert.equal(calls, 1);
});

test('failed or mismatched fallback is never cached', async () => {
    let calls = 0;
    const lookup = createLookup(async () => null, async () => {
        if (++calls === 1) throw Error('unavailable');
        if (calls === 2) return { ...user, pk: '9' };
        return user;
    });
    const read = () => lookup(user.pk, '7d');
    await assert.rejects(read, /unavailable/);
    await assert.rejects(read, /Invalid Instagram/);
    assert.equal((await read()).credits_charged, 1);
    assert.equal((await read()).credits_charged, 0);
});

test('numeric failures pause direct calls across different IDs', async () => {
    let calls = 0;
    const lookup = createLookup(async () => { calls++; throw Error('offline'); },
        async id => ({ ...user, pk: id }));
    for (const id of ['1','2','3','4']) await lookup(id, '1d');
    assert.equal(calls, 3);
});

test('browser uses learned handle and rejects other IDs', async () => {
    let fallbackCalls = 0;
    const lookup = createLookup(async () => null, async () => {
        fallbackCalls++;
        return { ...user, credits_charged: 0 };
    }, async (id, handle) => {
        assert.equal(handle, user.username);
        return fallbackCalls === 1 ? { ...user, pk: '99' } : user;
    });
    await lookup(user.pk, '1d');
    await lookup(user.pk, '1d');
    assert.equal((await lookup(user.pk, '1d')).pk, user.pk);
    assert.equal(fallbackCalls, 2);
});

test('GraphQL parser verifies identity, maps counts and omits posts', () => {
    const { extractProfile } = require('../scrapers/instagram-basic-browser');
    const payload = { data: { user: { ...user, edge_followed_by: { count: 123 },
        edge_follow: { count: 0 }, edge_owner_to_timeline_media: { count: 5, edges: [{}] } } } };
    assert.deepEqual(extractProfile(payload, user.pk, 'Zuck'), {
        ...user, id: user.pk, follower_count: 123, following_count: 0, media_count: 5 });
    assert.equal(extractProfile(payload, '999', 'zuck'), undefined);
    assert.equal(extractProfile(payload, user.pk, 'other'), undefined);
    assert.equal(extractProfile({ data: { user } }, user.pk, 'zuck'), undefined);
});

test('explicit handle uses browser first and pauses after three misses', async () => {
    let attempts = 0;
    const lookup = createLookup(async () => null, async id => ({ ...user, pk: id }),
        async () => { attempts++; return null; });
    for (const id of ['1','2','3','4']) await lookup(id, '1d', 'zuck');
    assert.equal(attempts, 3);
});

test('known ID uses the browser without calling either numeric provider', async () => {
    const visits = [];
    const lookup = createLookup(assert.fail, assert.fail, async (id, handle) => {
        visits.push([id, handle]);
        return user;
    });
    lookup.rememberProfile({ pk: user.pk, id: '987', username: user.username });
    lookup.rememberProfile({ pk: user.pk, username: 'bad/path' });
    assert.equal((await lookup(user.pk, '7d')).credits_charged, 1);
    assert.equal((await lookup(user.pk, '7d')).credits_charged, 0);
    assert.deepEqual(visits, [[user.pk, user.username]]);
});

test('browser mismatch or timeout uses the existing fallback once', async () => {
    for (const browser of [async () => ({ ...user, username: 'wrong' }), async () => { throw Error('timeout'); }]) {
        let calls = 0;
        const lookup = createLookup(assert.fail, async () => {
            calls++;
            return { ...user, credits_remaining: 100, credits_charged: 1 };
        }, browser);
        assert.deepEqual(await lookup(user.pk, '7d', user.username), { ...user, credits_charged: 1 });
        assert.equal(calls, 1);
    }
});

const { extractDocument } = require('../scrapers/instagram-basic-browser');
function documentWith(data, description = '') {
    const result = { __bbox: { result: { data } } };
    const preload = { require: [['loader', null, null, [{ __bbox: { require: [['relay', null, null, [0, result]]] } }]]] };
    return '<meta property="og:description" content="' + description + '">' +
        '<script type="application/json">{"pk":"314216","profile_pic_url":</script>' +
        '<script type="application/json">' + JSON.stringify(preload) + '</script>';
}

const publicUser = { ...user, id: '17841401746480004', follower_count: 123456, following_count: 0 };

test('preloaded profile uses the public ID and exact counts without copying posts or billing fields', () => {
    const html = documentWith({ xig_user_by_username: { ...publicUser, credits_charged: 44,
        polaris_ordered_timeline_connection: { edges: [{}] } } }, '123K Followers, 0 Following, 1,234 Posts - (@zuck)');
    assert.deepEqual(extractDocument(html, user.pk, 'Zuck'), { ...publicUser, id: user.pk, media_count: 1234 });
    assert.equal(extractDocument(html, publicUser.id, user.username), undefined);
    assert.equal(extractDocument(html, user.pk, 'wrong'), undefined);
});

test('missing or rounded counts are never guessed from display text', () => {
    for (const description of ['', '2 Following, 3K Posts - (@zuck)', '3 Following, 77 Posts - (@other)']) {
        const html = documentWith({ xig_user_by_username: publicUser }, description);
        assert.equal(extractDocument(html, user.pk, user.username).media_count, null);
    }
    const html = documentWith({ xig_user_by_username: { ...publicUser, media_count: 0 } }, '0 Following, 10 Posts - (@zuck)');
    assert.equal(extractDocument(html, user.pk, user.username).media_count, 0);
});

test('recommendations and incomplete profiles do not qualify as a basic profile', () => {
    for (const data of [
        { xig_user_by_igid_v2: { ayml_logged_out: { user: publicUser } } },
        { xig_user_by_username: { ...publicUser, follower_count: -1 } },
        { xig_user_by_username: { ...publicUser, following_count: null } }
    ]) {
        assert.equal(extractDocument(documentWith(data), user.pk, user.username), undefined);
    }
});

const networks = { primary: 'decodo', backup: 'oxylabs' };

test('GET /v1/instagram/basic-profile resolves the ID directly after a stale handle', async () => {
    let reads = 0;
    const lookup = createLookup(assert.fail, async () => user, assert.fail, { ...networks,
        readPage: async () => { reads++; throw Object.assign(Error('Missing'), { statusCode: 404 }); } });
    const result = await lookup(user.pk, undefined, 'oldname', charge => assert.equal(charge, 1));
    assert.equal(result.username, user.username);
    assert.equal(reads, 1);
});

test('browser uses Oxylabs after a primary error and caches the result once', async () => {
    const calls = [];
    const lookup = createLookup(assert.fail, assert.fail, async (id, handle, proxy) => {
        calls.push(proxy);
        if (proxy === networks.primary) throw Error('offline');
        return user;
    }, networks);
    const read = () => lookup(user.pk, '1d', user.username);
    assert.equal((await read()).credits_charged, 1);
    assert.equal((await read()).credits_charged, 0);
    assert.deepEqual(calls, ['decodo', 'oxylabs']);
});

test('numeric lookup rejects two mismatches then preserves free ScrapeCreators billing', async () => {
    const calls = [];
    const lookup = createLookup(async (id, proxy) => {
        calls.push(proxy);
        return { ...user, pk: '999' };
    }, async () => {
        calls.push('scrapecreators');
        return { ...user, credits_charged: 0 };
    }, assert.fail, networks);
    assert.equal((await lookup(user.pk, '1d')).credits_charged, 0);
    assert.deepEqual(calls, ['decodo', 'oxylabs', 'scrapecreators']);
});

test('primary cooldown leaves backup active and browser cooldown independent', async () => {
    const calls = [];
    const lookup = createLookup(async (id, proxy) => {
        calls.push(proxy);
        if (proxy === 'oxylabs') return { ...user, pk: id };
    }, assert.fail, async (id, handle, proxy) => {
        calls.push(proxy);
        return user;
    }, networks);
    for (const id of ['1', '2', '3', '4']) await lookup(id, '1d');
    await lookup(user.pk, '1d', user.username);
    assert.deepEqual(calls, ['decodo', 'oxylabs', 'decodo', 'oxylabs', 'decodo', 'oxylabs', 'oxylabs', 'decodo']);
});

test('new lookups queue, duplicates share work and overload never buys a fallback', async () => {
    const started = [];
    let release, debits = 0, fallbacks = 0;
    const gate = new Promise(resolve => { release = resolve; });
    const lookup = createLookup(assert.fail, () => { fallbacks++; return user; }, assert.fail, {
        ...networks, concurrency: 1, queueLimit: 2,
        readPage: async id => {
            started.push(id);
            await gate;
            return { ...user, pk: id };
        }
    });
    const run = id => lookup(id, '1d', user.username, cost => { debits += cost; });
    const requests = [run('1'), run('2'), run('3'), run('2')];
    await assert.rejects(run('4'), ProfileBusyError);
    assert.deepEqual(started, ['1']);
    release();
    assert.deepEqual((await Promise.all(requests)).map(p => p.credits_charged), [1, 1, 1, 0]);
    assert.deepEqual(started, ['1', '2', '3']);
    assert.equal(debits, 3);
    assert.equal(fallbacks, 0);
});

test('browser queue expiration does not count as proxy failure or trigger paid overflow', async () => {
    let release, browsers = 0, fallbacks = 0;
    const gate = new Promise(resolve => { release = resolve; });
    const lookup = createLookup(assert.fail, () => { fallbacks++; return user; }, async id => {
        browsers++;
        await gate;
        return { ...user, pk: id };
    }, { ...networks, browserConcurrency: 1, waitMs: 20, readPage: async () => undefined });
    const run = id => lookup(id, '1d', user.username);
    const first = run('1');
    await Promise.all(['2', '3', '4'].map(id => assert.rejects(run(id), ProfileBusyError)));
    release();
    await first;
    await run('2');
    assert.equal(browsers, 2);
    assert.equal(fallbacks, 0);
});

test('failed credit commit does not publish a free cache entry', async () => {
    let calls = 0;
    const lookup = createLookup(async () => { calls++; return user; }, assert.fail);
    await assert.rejects(lookup(user.pk, '1d', null, () => { throw Error('debit failed'); }), /debit failed/);
    assert.equal((await lookup(user.pk, '1d')).credits_charged, 1);
    assert.equal(calls, 2);
});

test('concurrent debits refresh stale balances and cannot spend more than available', async () => {
    let credits = 20;
    const db = {
        from() {
            const filters = {};
            return {
                eq(key, value) { filters[key] = value; return this; },
                update(values) { this.values = values; return this; },
                select() {
                    if (!this.values) return this;
                    assert.equal(filters.id, 'customer');
                    if (filters.credits !== credits) return { data: [] };
                    credits = this.values.credits;
                    return { data: [{ credits }] };
                },
                single() { return { data: { credits } }; }
            };
        }
    };
    const instanceA = createProfileDebit(db);
    const instanceB = createProfileDebit(db);
    const results = await Promise.allSettled(Array.from({ length: 24 }, (_, i) =>
        (i % 2 ? instanceA : instanceB)({ id: 'customer', credits: 25 }, 1)));
    assert.equal(credits, 0);
    assert.equal(results.filter(r => r.status === 'fulfilled').length, 20);
    assert.equal(results.filter(r => r.reason?.statusCode === 403).length, 4);
    credits = 21;
    const customer = { id: 'customer', credits };
    assert.equal(await instanceA(customer, 11), 10);
    await assert.rejects(instanceB(customer, 11), { statusCode: 403 });
    assert.equal(credits, 10);
    credits = 29;
    const replies = { id: 'customer', credits };
    assert.equal(await instanceA(replies, 15), 14);
    await assert.rejects(instanceB(replies, 15), { statusCode: 403 });
    assert.equal(credits, 14);
});
