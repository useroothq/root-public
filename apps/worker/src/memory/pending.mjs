// Memory writes still in flight (GET-1152). The mention writers run fire-and-forget beside the read
// that set them going, so a live webhook never waits on them. A process that ends on its own (an
// own-plan backfill run) must not end under them: the judge's answer is in, and the row write after
// it would be cut off. So every write registers here, and such a run drains the set before it says
// it is done. In a long-lived worker the set just empties itself.

const inFlight = new Set();

/** Register a write; returns it unchanged, so the caller's own `.catch` still applies. */
export function trackMemoryWrite(promise) {
  inFlight.add(promise);
  const forget = () => inFlight.delete(promise);
  promise.then(forget, forget);
  return promise;
}

/** How many writes are still running. */
export const pendingMemoryWrites = () => inFlight.size;

/** Wait until none is running, including any a finishing write set going. Never throws. */
export async function drainMemoryWrites() {
  while (inFlight.size) await Promise.allSettled([...inFlight]);
}
