// One tiny guard: while a job is running, a second call does NOT start another.
//
// A save button can be tapped twice before the screen has re-rendered, so a
// `saving` value held in React state is too slow to stop the second tap. The
// flag lives in a plain object (a React ref) that is set synchronously, before
// the first `await`, and is released in a `finally` so a job that fails can be
// tried again.
export interface FlightFlag { current: boolean }

/**
 * Run `job` unless one is already in flight on this flag. A call that arrives
 * while the flag is up returns `whenBusy` at once and runs nothing.
 */
export async function runOnce<R>(flag: FlightFlag, job: () => Promise<R>, whenBusy: R): Promise<R> {
  if (flag.current) return whenBusy;
  flag.current = true;
  try {
    return await job();
  } finally {
    flag.current = false;
  }
}
