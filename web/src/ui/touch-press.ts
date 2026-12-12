import {
  beginLongPress,
  type LongPressGesture,
  moveLongPress,
  PRESS_DELAY_MS,
} from "./touch-gestures";

/**
 * Marks the control a finger holds inside `root` with `data-pressed`, after
 * the grid cells' press delay, so a scroll that starts on it doesn't flash it
 * (#177, #197). A move past the cells' slop, a lift or a cancel clears it.
 * Only a touch presses; a mouse has hover. Returns the cleanup.
 */
export function watchTouchPress(root: HTMLElement, controls: string) {
  let gesture: LongPressGesture | undefined;
  let pressed: Element | undefined;
  let timer: number | undefined;
  const release = () => {
    window.clearTimeout(timer);
    if (gesture) gesture.cancelled = true;
    gesture = undefined;
    pressed?.removeAttribute("data-pressed");
    pressed = undefined;
  };
  const down = (event: PointerEvent) => {
    release();
    if (event.pointerType !== "touch") return;
    const control = (event.target as Element).closest(controls);
    if (!control || !root.contains(control)) return;
    const current = beginLongPress(
      event.clientX,
      event.clientY,
      performance.now(),
    );
    gesture = current;
    timer = window.setTimeout(() => {
      if (current.cancelled) return;
      pressed = control;
      control.setAttribute("data-pressed", "");
    }, PRESS_DELAY_MS);
  };
  const move = (event: PointerEvent) => {
    if (gesture && moveLongPress(gesture, event.clientX, event.clientY))
      release();
  };
  root.addEventListener("pointerdown", down);
  root.addEventListener("pointermove", move);
  window.addEventListener("pointerup", release);
  window.addEventListener("pointercancel", release);
  return () => {
    release();
    root.removeEventListener("pointerdown", down);
    root.removeEventListener("pointermove", move);
    window.removeEventListener("pointerup", release);
    window.removeEventListener("pointercancel", release);
  };
}
