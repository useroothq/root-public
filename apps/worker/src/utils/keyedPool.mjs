// Filing a sync's events and emails several at a time (GET-1351) without making the same person
// twice. Each item names its keys (the people on it, their company domain, its thread); an item
// waits only for the earlier items that share a key, and everything else runs alongside it.

/**
 * Locks by key. `run(keys, fn)` runs fn once every earlier holder of any of those keys is done.
 * The keys are taken at the call, in call order, so two items sharing a key run in the order they
 * were started and nothing can deadlock: a holder only ever waits on holders registered before it.
 */
export function keyedLocks() {
  const tails = new Map();
  return async function run(keys, fn) {
    const uniq = [...new Set(keys.filter(Boolean))];
    const prior = uniq.map((k) => tails.get(k)).filter(Boolean);
    let release;
    const mine = new Promise((r) => { release = r; });
    for (const k of uniq) tails.set(k, mine);
    try {
      if (prior.length) await Promise.all(prior);
      return await fn();
    } finally {
      release();
      for (const k of uniq) if (tails.get(k) === mine) tails.delete(k);
    }
  };
}

/** How many to file at once: SYNC_FILE_CONCURRENCY, else 8. */
export function fileConcurrency(env = process.env) {
  const n = Number.parseInt(env.SYNC_FILE_CONCURRENCY ?? '', 10);
  return Number.isFinite(n) && n >= 1 ? Math.min(n, 32) : 8;
}

/** How far ahead a free worker looks for an item no running or earlier item holds a key of. */
export const LOOKAHEAD = 500;

/**
 * Run `fn` over `items`, at most `limit` at once, items sharing a key one after another in list
 * order. `onDone(done, total)` after each item, so the last call is (total, total). An item that
 * throws is passed to `onError` and the rest carry on.
 *
 * A free worker takes the first waiting item whose keys no running item holds and no earlier
 * waiting item shares (GET-1476). Before, a worker took the next item in line and waited on it: a
 * teammate on most meetings put every worker behind one key and the sync ran one event at a time.
 * Order per key is kept: an item never starts before an earlier one it shares a key with.
 */
export async function keyedPool(items, { limit = 8, keysOf = () => [], fn, onDone = null, onError = null }) {
  if (!items.length) return;
  const keys = items.map((it) => [...new Set((keysOf(it) ?? []).filter(Boolean))]);
  const waiting = items.map((_, i) => i);
  const held = new Set();
  const cap = Math.max(1, limit);
  let running = 0;
  let done = 0;
  await new Promise((resolve) => {
    const pump = () => {
      while (running < cap && waiting.length) {
        const ahead = new Set();
        let at = -1;
        for (let j = 0; j < waiting.length && j < LOOKAHEAD; j++) {
          const ks = keys[waiting[j]];
          if (ks.every((k) => !held.has(k) && !ahead.has(k))) { at = j; break; }
          for (const k of ks) ahead.add(k);
        }
        if (at < 0) return;
        const i = waiting.splice(at, 1)[0];
        for (const k of keys[i]) held.add(k);
        running++;
        Promise.resolve()
          .then(() => fn(items[i], i))
          .catch((e) => onError?.(e, items[i]))
          .finally(() => {
            for (const k of keys[i]) held.delete(k);
            running--;
            done += 1;   // counted apart: onDone?.(++done) skips the ++ when there is no onDone
            onDone?.(done, items.length);
            if (done === items.length) resolve(); else pump();
          });
      }
    };
    pump();
  });
}
