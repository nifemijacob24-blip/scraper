class ProfileBusyError extends Error {
    constructor(queue, timedOut = false) {
        super('Profile lookup capacity reached. Please retry shortly.');
        this.queue = queue;
        this.timedOut = timedOut;
    }
}

// Only distinct cache misses enter the queue. Transfer a slot directly to the
// oldest waiter so a new arrival cannot jump ahead or increase concurrency.
function createQueue(limit, maxWaiting, waitMs, queue) {
    let running = 0;
    const waiting = [];

    return async function run(task, { wait = true } = {}) {
        if (running < limit) {
            running++;
        } else {
            if (!wait || waiting.length >= maxWaiting) throw new ProfileBusyError(queue);
            await new Promise((resolve, reject) => {
                const waiter = { resolve };
                waiter.timer = setTimeout(() => {
                    waiting.splice(waiting.indexOf(waiter), 1);
                    reject(new ProfileBusyError(queue, true));
                }, waitMs);
                waiting.push(waiter);
            });
        }
        try {
            return await task();
        } finally {
            const next = waiting.shift();
            if (next) {
                clearTimeout(next.timer);
                next.resolve();
            } else {
                running--;
            }
        }
    };
}

module.exports = { createQueue, ProfileBusyError };
