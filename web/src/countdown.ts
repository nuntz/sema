/** How long an Undo lasts, a clear's and an Unkeep's alike. */
export const UNDO_MS = 8_000;

/** Why a notice's countdown waits: the pointer rests on it, or focus is in
 * it. */
export type PauseReason = "hover" | "focus";

/** A notice's countdown, which waits while the pointer rests on the notice or
 * focus is in it, then runs on for the time it had left. `onEnd` runs once
 * the time is up. The reasons to pause outlive a restart, since a notice
 * whose contents change keeps its element and the pointer on it; `cancel`
 * forgets them, for a notice that goes. */
export function createPausableCountdown(onEnd: () => void) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  // The time left; undefined while nothing counts down.
  let remaining: number | undefined;
  let pausable = true;
  let deadline = 0;
  const pauses = new Set<PauseReason>();
  const stop = () => {
    clearTimeout(timer);
    timer = undefined;
  };
  const paused = () => pausable && pauses.size > 0;
  const run = () => {
    if (timer || remaining === undefined || paused()) return;
    deadline = Date.now() + remaining;
    timer = setTimeout(() => {
      timer = undefined;
      remaining = undefined;
      onEnd();
    }, remaining);
  };
  return {
    /** Counts `ms` down afresh; with `ms` undefined, nothing ends it until
     * the next start or a cancel. `pausable: false` runs on whatever rests on
     * it. */
    start(ms: number | undefined, { pausable: canPause = true } = {}) {
      stop();
      remaining = ms;
      pausable = canPause;
      run();
    },
    /** Stops the countdown, and forgets why it was paused. */
    cancel() {
      stop();
      remaining = undefined;
      pauses.clear();
    },
    pause(reason: PauseReason, on: boolean) {
      if (on) pauses.add(reason);
      else pauses.delete(reason);
      if (paused() && timer) {
        remaining = Math.max(0, deadline - Date.now());
        stop();
      } else run();
    },
  };
}
