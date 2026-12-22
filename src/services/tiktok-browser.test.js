const test = require('node:test');
const assert = require('node:assert/strict');
const { identify, inspect, pageState } = require('../../scripts/check-tiktok-browser');

const api = 'https://www.tiktok.com/api/';

test('TikTok browser check isolates first-page responses for the correct public fixture', () => {
    const url = api + 'search/item/full/?keyword=coffee&offset=0';
    assert.equal(identify(url, 'keyword'), 'keyword');
    assert.equal(identify(url, 'users'), 'otherSearch');
    assert.equal(identify(url.replace('www.tiktok.com', 'www.tiktok.com.example.org'), 'keyword'), undefined);
    assert.equal(identify(url.replace('coffee', 'other'), 'keyword'), undefined);
    assert.equal(identify(url.replace('offset=0', 'offset=10'), 'keyword'), undefined);
    assert.equal(identify(api + 'search/user/full/?keyword=coffee', 'users'), 'users');
    const followers = api + 'user/list/?secUid=example&scene=67';
    assert.equal(identify(followers, 'followers', 'example'), 'followers');
    assert.equal(identify(followers, 'followers', 'wrong'), undefined);
    assert.equal(identify(followers.replace('67', '21'), 'followers', 'example'), undefined);
});

test('TikTok browser check rejects empty, incomplete and mismatched pages and reports only candidate counts', () => {
    const user = { uid: '7777777777777777777', unique_id: 'fixture' };
    const payload = { status_code: 0, user_list: [{ user_info: user }], has_more: 1, cursor: 10 };
    assert.equal(inspect({ status_code: 0 }, 'users'), 'no-rows');
    assert.equal(inspect({ ...payload, cursor: 0 }, 'users'), 'missing-pagination');
    assert.equal(inspect({ ...payload, status_code: 1 }, 'users'), 'api-error');
    assert.equal(inspect({ ...payload, user_list: [{}] }, 'users'), 'missing-identity');
    assert.deepEqual(inspect(payload, 'users'), { candidates: 1 });
    const video = { id: '123', author: user, stats: {}, video: {} };
    assert.deepEqual(inspect({ statusCode: 0, itemList: [video, video], hasMore: false }, 'keyword'), { candidates: 1 });
});

test('TikTok browser check stops on sign-in, challenges and private accounts', () => {
    const vm = require('node:vm');
    const check = innerText => vm.runInNewContext('(' + pageState.toString() + ')()', {
        document: { body: { innerText }, querySelector: () => null }, location: { pathname: '/search/user' }
    });
    assert.equal(check('Log in to search'), 'login');
    assert.equal(check('Verify to continue'), 'challenge');
    assert.equal(check('This account is private'), 'private');
    assert.equal(check('For You\nLog in\nVideos'), '');
});
