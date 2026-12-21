/**
 * Per-user in-process single-flight & serialized coalescing coordinator.
 *
 * Prevents overlapping executions of the same user-scoped sync operation within
 * a Node.js process (eliminating in-process stale-delete races and thundering herds):
 * - If no run is active for `userKey`, executes `fn(...args)` immediately.
 * - If a run IS already active for `userKey`, queues at most ONE coalesced follow-up
 *   pass using the latest arguments and returns a shared promise for all concurrent
 *   waiters. That guarantees mutations arriving mid-sync are never missed while
 *   bounding total executions to at most 2 sequential passes under any burst.
 */
export const createPerUserSyncCoordinator = () => {
  const states = new Map();

  const run = (userId, args, fn) => {
    const key = String(userId);
    const existing = states.get(key);

    if (existing) {
      existing.rerunNeeded = true;
      existing.latestArgs = args;
      existing.latestFn = fn;

      if (!existing.pendingPromise) {
        existing.pendingPromise = new Promise((resolve, reject) => {
          existing.resolvePending = resolve;
          existing.rejectPending = reject;
        });
      }
      return existing.pendingPromise;
    }

    const state = {
      rerunNeeded: false,
      latestArgs: args,
      latestFn: fn,
      pendingPromise: null,
      resolvePending: null,
      rejectPending: null,
    };
    states.set(key, state);

    const drainFollowUp = async () => {
      while (state.rerunNeeded) {
        const nextArgs = state.latestArgs;
        const nextFn = state.latestFn;
        const resolveNext = state.resolvePending;
        const rejectNext = state.rejectPending;

        state.rerunNeeded = false;
        state.pendingPromise = null;
        state.resolvePending = null;
        state.rejectPending = null;

        try {
          const followUpResult = await nextFn(...nextArgs);
          if (resolveNext) resolveNext(followUpResult);
        } catch (err) {
          if (rejectNext) rejectNext(err);
        }
      }
      states.delete(key);
    };

    return (async () => {
      try {
        return await fn(...args);
      } finally {
        if (state.rerunNeeded) {
          // Kick off coalesced follow-up pass asynchronously without blocking current caller's return
          void drainFollowUp();
        } else {
          states.delete(key);
        }
      }
    })();
  };

  const getActiveCount = () => states.size;

  return { run, getActiveCount };
};
