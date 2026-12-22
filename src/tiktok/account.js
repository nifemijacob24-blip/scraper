function accountTarget(handle, user_id) {
    if (handle === undefined && user_id === undefined) throw Error('Provide a TikTok handle or numeric user_id.');
    if (handle !== undefined) {
        if (typeof handle !== 'string' || !/^@?[\w.]{1,24}$/.test(handle.trim()) || handle.trim().endsWith('.')) {
            throw Error('Provide a TikTok handle with up to 24 letters, numbers, underscores or periods.');
        }
        handle = handle.trim().replace(/^@/, '').toLowerCase();
    }
    if (user_id !== undefined && (typeof user_id !== 'string' || !/^[1-9]\d{0,19}$/.test(user_id))) {
        throw Error('Set user_id to a positive numeric TikTok ID.');
    }
    return { handle, user_id };
}

module.exports = { accountTarget };
