import { createSignal, onCleanup } from "solid-js";
import { relativeAge, relativeAgo } from "./relative-time";

const [now, setNow] = createSignal(Date.now());
let users = 0;
let timer: ReturnType<typeof setInterval> | undefined;
function refresh() {
  if (document.visibilityState === "visible") setNow(Date.now());
}
function visibility() {
  clearInterval(timer);
  timer = undefined;
  if (document.visibilityState === "visible") {
    refresh();
    timer = setInterval(refresh, 60_000);
  }
}

// One timer shared by every mounted surface that shows an age or time left;
// sleeping tabs do no work.
export function useClock() {
  if (typeof document !== "undefined") {
    if (users++ === 0) {
      document.addEventListener("visibilitychange", visibility);
      visibility();
    }
    onCleanup(() => {
      if (--users === 0) {
        clearInterval(timer);
        document.removeEventListener("visibilitychange", visibility);
      }
    });
  }
  return now;
}
export { now as clockNow };

/** An Item's compact age now, "3m", tracking the shared clock. */
export function relativeTime(value: string): string {
  return relativeAge(value, now());
}

/** An Item's age now as a phrase, "3m ago", tracking the shared clock. */
export function relativeTimeAgo(value: string): string {
  return relativeAgo(value, now());
}
