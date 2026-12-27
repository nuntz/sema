/** The media query a touch screen matches: its main pointer is a finger.
 * Touch decides gestures and touch sizes at any width, and width
 * (`viewport.ts`) decides layout, so a phone on its side or a tablet keeps
 * its swipes and 44px targets under the desktop layout (#127). The image
 * Peek's layout alone also asks for touch, on a short screen
 * (`peekPhoneQuery`, #223). styles.css states the same query for its touch
 * sizes. */
export const coarsePointerQuery = "(pointer: coarse)";

export type InputKind = "keyboard" | "mouse" | "touch";

/** Which input the user last reached for, and the motion policy it sets (#88). A
 * surface moves or stays put by the last input anywhere, not only the one
 * that triggered it. Enter on a focused button counts as a key, though it
 * arrives as a click, a pen counts as touch, since it swipes, and a wheel or
 * a trackpad counts as the mouse, though it presses nothing (#195). Listening
 * in the capture phase on the window, before any Overlay's own capture
 * listener, sees keys that an Overlay stops.
 *
 * The grid's Cursor follows the same policy without asking here: a key
 * reveals the Cursor's action row, tray, badges and Peek in place, and a
 * hover fades them in. A hover sends no input this tracks, so the grid keys
 * that reveal on its own `keyboard-focus` class, which a pointer move clears
 * (`styles.css`, #183). */
export function createInputModality(target: EventTarget = window) {
  let last: InputKind | undefined;
  const onKey = () => {
    last = "keyboard";
  };
  const onPointer = (event: Event) => {
    const type = (event as PointerEvent).pointerType;
    last = type === "touch" || type === "pen" ? "touch" : "mouse";
  };
  const onTouch = () => {
    last = "touch";
  };
  const onWheel = () => {
    last = "mouse";
  };
  // Each removal passes the options object its listener was added with:
  // Node 24's EventTarget keeps a capture listener removed with `true`.
  const capture = { capture: true };
  const passiveCapture = { capture: true, passive: true };
  target.addEventListener("keydown", onKey, capture);
  target.addEventListener("pointerdown", onPointer, capture);
  target.addEventListener("touchstart", onTouch, passiveCapture);
  target.addEventListener("wheel", onWheel, passiveCapture);
  return {
    last: () => last,
    /** Core navigation, the reader, slides only for touch: its swipe-back
     * drags the reader with the finger, and the slide is how that gesture
     * lands. A key or a mouse repeats it all day, so any slide reads as
     * delay; with no input yet, it stays put. */
    slidesCoreNavigation: () => last === "touch",
    /** An occasional surface, a Peek over the grid, the reader's Peek or the
     * Dock, opens, closes, zooms, Docks and Expands with motion for any
     * pointer and in place for a key (#135), and so do a Peek's image and
     * the controls that come with its set when a filmstrip arrives (#226);
     * with no input yet, it moves. Motion that isn't the surface's own stays
     * for a key: the bump when a key reaches either end of a Peek's images,
     * the only sign it was heard, and an image's fade as its sharp version
     * loads (#89). */
    movesOccasionalSurface: () => last !== "keyboard",
    dispose() {
      target.removeEventListener("keydown", onKey, capture);
      target.removeEventListener("pointerdown", onPointer, capture);
      target.removeEventListener("touchstart", onTouch, passiveCapture);
      target.removeEventListener("wheel", onWheel, passiveCapture);
    },
  };
}
