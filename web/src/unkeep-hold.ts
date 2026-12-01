import { createSignal } from "solid-js";
import {
  createPausableCountdown,
  type PauseReason,
  UNDO_MS,
} from "./countdown";

/** An Unkeep held on the client until its Undo ends (#141). Past its Live
 * Window the server deletes an Unkept Item during the request, and a later
 * Keep returns 404, so the request waits for the Undo rather than being
 * reversed by a Keep.
 *
 * One Unkeep is held at a time. It is sent when its 8s run out, when another
 * Unkeep takes its place, or at once by `release` (the page hidden, a clear
 * taking the Undo, signing out); `undo` cancels it unsent. The 8s pause while
 * the toast is hovered or holds focus. */
export function createUnkeepHold<T>(
  send: (held: T, keepalive: boolean) => Promise<void> | void,
) {
  const [held, setHeld] = createSignal<T>();
  const countdown = createPausableCountdown(() => void release());
  // The toast goes with what it held, so its element reports no leave or
  // blur: forget why it was paused.
  const take = () => {
    const current = held();
    countdown.cancel();
    setHeld(undefined);
    return current;
  };
  /** Sends the held Unkeep now; settles once its request has. */
  const release = async (keepalive = false) => {
    const current = take();
    if (current) await send(current, keepalive);
  };
  return {
    held,
    /** Holds `next`, sending the Unkeep it replaces. A pointer resting on
     * the toast, which stays as its contents change, still holds it. */
    hold(next: T) {
      const previous = held();
      setHeld(() => next);
      countdown.start(UNDO_MS);
      if (previous) void send(previous, false);
    },
    /** Cancels the held Unkeep unsent and returns it. */
    undo: take,
    release,
    pause(reason: PauseReason, on: boolean) {
      countdown.pause(reason, on);
    },
    dispose: () => countdown.cancel(),
  };
}
