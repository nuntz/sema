export type SwipeAxis = "pending" | "horizontal" | "vertical";
export const LONG_PRESS_MS = 420;
/** How long a finger rests on a control before its press shows, so a scroll
 * that starts on it doesn't flash it (#177). */
export const PRESS_DELAY_MS = 80;

export interface SwipeGesture {
  startX: number;
  startY: number;
  startedAt: number;
  axis: SwipeAxis;
  eligible: boolean;
  /** Where the finger has been, the last ~100ms of it, newest last. */
  samples: { x: number; at: number }[];
}

/** A swipe commits on this share of the viewport's width, or on a release
 * faster than `SWIPE_COMMIT_VELOCITY` once it has covered
 * `SWIPE_FLICK_DISTANCE`, to Next and to close alike (#204). */
const SWIPE_COMMIT_SHARE = 0.35;
/** In px/ms, over the last `RELEASE_WINDOW_MS` before the finger lifts. */
const SWIPE_COMMIT_VELOCITY = 0.5;
/** In px: a shorter flick, such as a twitch as a finger lands, snaps back. */
const SWIPE_FLICK_DISTANCE = 60;
const RELEASE_WINDOW_MS = 100;

export interface LongPressGesture {
  startX: number;
  startY: number;
  startedAt: number;
  cancelled: boolean;
}

export function beginLongPress(
  x: number,
  y: number,
  startedAt: number,
): LongPressGesture {
  return { startX: x, startY: y, startedAt, cancelled: false };
}

export function moveLongPress(
  gesture: LongPressGesture,
  x: number,
  y: number,
): boolean {
  if (Math.hypot(x - gesture.startX, y - gesture.startY) > 8)
    gesture.cancelled = true;
  return gesture.cancelled;
}

export function longPressReady(
  gesture: LongPressGesture,
  now: number,
): boolean {
  return !gesture.cancelled && now - gesture.startedAt >= LONG_PRESS_MS;
}

export function beginSwipe(
  x: number,
  y: number,
  startedAt: number,
  viewportWidth: number,
): SwipeGesture {
  return {
    startX: x,
    startY: y,
    startedAt,
    axis: "pending",
    samples: [{ x, at: startedAt }],
    // iOS also owns edge history gestures in the installed app. Handling
    // those here slides the reader inside an already-moving webview.
    eligible: x >= 24 && x <= viewportWidth - 24,
  };
}

/** Follows the finger to `x`, `y` at `at`, and locks the gesture's axis once
 * it has moved 10px. */
export function moveSwipe(
  gesture: SwipeGesture,
  x: number,
  y: number,
  at: number,
): SwipeAxis {
  gesture.samples.push({ x, at });
  while (at - gesture.samples[0].at > RELEASE_WINDOW_MS)
    gesture.samples.shift();
  if (!gesture.eligible || gesture.axis !== "pending") return gesture.axis;
  const dx = x - gesture.startX;
  const dy = y - gesture.startY;
  if (Math.hypot(dx, dy) < 10) return "pending";
  gesture.axis = Math.abs(dx) > Math.abs(dy) ? "horizontal" : "vertical";
  return gesture.axis;
}

/** What a horizontal swipe lifted at `endedAt` does: leftward to Next,
 * rightward to close, each once it covers 35% of the width, or 60px and
 * lifts moving faster than 0.5px/ms that way; otherwise it snaps back. */
export function swipeCommit(
  gesture: SwipeGesture,
  endedAt: number,
  viewportWidth: number,
): "next" | "close" | undefined {
  if (!gesture.eligible || gesture.axis !== "horizontal") return;
  const last = gesture.samples[gesture.samples.length - 1];
  const distance = last.x - gesture.startX;
  if (distance === 0) return;
  // A finger that rested longer than the window before lifting has no samples
  // in it: from its last one it moved nowhere.
  const from =
    gesture.samples.find(({ at }) => endedAt - at <= RELEASE_WINDOW_MS) ?? last;
  const velocity = (last.x - from.x) / Math.max(1, endedAt - from.at);
  const direction = Math.sign(distance);
  const flicked =
    Math.abs(distance) >= SWIPE_FLICK_DISTANCE &&
    velocity * direction > SWIPE_COMMIT_VELOCITY;
  if (Math.abs(distance) < viewportWidth * SWIPE_COMMIT_SHARE && !flicked)
    return;
  return direction < 0 ? "next" : "close";
}

export function swipeOffset(
  gesture: SwipeGesture,
  x: number,
  canNext: boolean,
): number {
  if (gesture.axis !== "horizontal") return 0;
  const dx = x - gesture.startX;
  if (dx >= 0) return 0;
  return canNext ? dx : Math.max(-96, dx * 0.16);
}

export function panelOffset(
  gesture: SwipeGesture,
  x: number,
  viewportWidth: number,
): number {
  if (!gesture.eligible || gesture.axis !== "horizontal") return 0;
  return Math.max(0, Math.min(viewportWidth, x - gesture.startX));
}
