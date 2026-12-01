import { createSignal } from "solid-js";
import type { Item } from "./types";

/** How long an Unkeep's Undo lasts, as a clear's does. */
export const UNKEEP_UNDO_MS = 8_000;

/** An Unkeep held on the client until its Undo ends (#141). Past its Live
 * Window the server deletes an Unkept Item during the request, and a later
 * Keep returns 404, so the request waits for the Undo rather than being
 * reversed by a Keep.
 *
 * One Unkeep is held at a time. It is sent when its 8s run out, when another
 * Unkeep takes its place, or at once by `release` (the page hidden, a clear
 * taking the Undo, signing out); `undo` cancels it unsent. The 8s pause while
 * the toast is hovered or holds focus. */
export function createUnkeepHold<T extends { item: Item }>(
  send: (held: T, keepalive: boolean) => Promise<void> | void,
) {
  const [held, setHeld] = createSignal<T>();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let remaining = UNKEEP_UNDO_MS;
  let deadline = 0;
  const holds = new Set<"hover" | "focus">();
  const stop = () => {
    clearTimeout(timer);
    timer = undefined;
  };
  const run = () => {
    if (timer || !held() || holds.size > 0) return;
    deadline = Date.now() + remaining;
    timer = setTimeout(() => void release(), remaining);
  };
  // The toast goes with what it held, so its element reports no leave or
  // blur: forget why it was paused.
  const take = () => {
    const current = held();
    stop();
    holds.clear();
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
      stop();
      setHeld(() => next);
      remaining = UNKEEP_UNDO_MS;
      if (previous) void send(previous, false);
      run();
    },
    /** Cancels the held Unkeep unsent and returns it. */
    undo: take,
    release,
    pause(reason: "hover" | "focus", on: boolean) {
      if (on) holds.add(reason);
      else holds.delete(reason);
      if (holds.size > 0 && timer) {
        remaining = Math.max(0, deadline - Date.now());
        stop();
      } else run();
    },
    dispose: stop,
  };
}
