// One small function: run `fn` while holding a named lock, WAITING its turn.
//
// Where the Web Locks API exists (every browser the app targets) the request
// queues behind any other window or tab holding the same name, so a
// read-then-write in one window cannot interleave with another window's. It is
// deliberately NOT `ifAvailable`: db.ts's own restore/backup guard refuses
// instead of waiting, which is right for a long job and wrong for a save.
//
// The wait has a limit (10 seconds by default). The request carries an
// AbortSignal; an abort only affects a request that is still WAITING, so it can
// never interrupt a write that has started. On that abort the caller gets a
// plain error and `fn` never runs, because a real holder exists and running
// unlocked would defeat the lock.
//
// Where `navigator.locks` is absent (Node's test runner, an old WebView), or the
// request is rejected before it ever started `fn`, the same name falls back to a
// module-level promise chain. That still serialises every caller inside ONE
// window or process (a double tap), just not across windows.
const chains = new Map<string, Promise<unknown>>();

export const WAIT_LIMIT_MS = 10000;
/** Shown whenever a write fails or its wait runs out. */
export const MSG_SAVE_FAILED = 'That could not be saved. Try again.';
export const MSG_WAIT_TIMED_OUT = MSG_SAVE_FAILED;

function viaChain<T>(name: string, fn: () => Promise<T>): Promise<T> {
  const previous = chains.get(name) ?? Promise.resolve();
  const run = previous.then(() => fn());
  // The next caller waits for this one to SETTLE, whether it succeeded or threw.
  chains.set(name, run.then(() => undefined, () => undefined));
  return run;
}

export async function withWaitingLock<T>(
  name: string, fn: () => Promise<T>, waitLimitMs: number = WAIT_LIMIT_MS
): Promise<T> {
  const locks = typeof navigator !== 'undefined' ? navigator.locks : undefined;
  if (!(locks && typeof locks.request === 'function')) return viaChain(name, fn);

  let started = false;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), waitLimitMs);
  try {
    return (await locks.request(name, { signal: controller.signal }, async () => {
      started = true;
      clearTimeout(timer);
      return fn();
    })) as T;
  } catch (err) {
    // `fn` ran (or is running): its own error is the answer, and it is never run twice.
    if (started) throw err;
    // Our own timer fired while still waiting: a holder exists, so do not run unlocked.
    if (controller.signal.aborted) throw new Error(MSG_WAIT_TIMED_OUT);
    // The request itself failed before `fn` began: the chain still serialises this window.
    return viaChain(name, fn);
  } finally {
    clearTimeout(timer);
  }
}
