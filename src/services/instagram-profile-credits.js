const POST_DOWNLOAD_COST = 1 + 10;
const COMMENTS_WITH_REPLIES_COST = 15;

// Provider costs are never passed through to customers. Free provider cache
// hits and local hits stay free even when a fresh page took multiple calls.
function resultCost({ cached, credits_charged }) {
    if (cached === true) return 0;
    const amount = Number(credits_charged ?? 1);
    if (!Number.isFinite(amount) || amount < 0) throw new Error('Invalid provider charge');
    return amount === 0 ? 0 : 1;
}

// Serialize only the debit, not the profile lookup. The conditional update also
// protects against concurrent debits from another instance of this route.
function createProfileDebit(db) {
    const pending = new Map();

    async function debit(id, balance, cost) {
        for (let attempt = 0; attempt < 5; attempt++) {
            if (balance < cost) {
                const error = new Error('Insufficient credits.');
                error.statusCode = 403;
                throw error;
            }
            const result = await db.from('profiles')
                .update({ credits: balance - cost })
                .eq('id', id).eq('credits', balance).select('credits');
            if (result.error) break;
            if (result.data?.length === 1) return result.data[0].credits;

            // No row matched. Refresh after a concurrent balance change.
            const current = await db.from('profiles').select('credits').eq('id', id).single();
            if (current.error || !current.data) break;
            balance = current.data.credits;
        }
        throw new Error('Could not confirm credit balance.');
    }

    return async function charge(user, cost) {
        if (![1, 5, 10, POST_DOWNLOAD_COST, COMMENTS_WITH_REPLIES_COST].includes(cost)) throw new Error('Unexpected debit amount');
        const previous = pending.get(user.id);
        const task = (previous || Promise.resolve(user.credits))
            .catch(() => user.credits)
            .then(balance => debit(user.id, balance, cost));
        pending.set(user.id, task);
        try {
            return await task;
        } finally {
            if (pending.get(user.id) === task) pending.delete(user.id);
        }
    };
}

module.exports = { createProfileDebit, resultCost, POST_DOWNLOAD_COST, COMMENTS_WITH_REPLIES_COST };
