import { createEffect, createSignal, onCleanup, onMount } from "solid-js";
import { phoneViewportQuery } from "../viewport";
import { closeOverlay, pushOverlay } from "./overlay-history";

const ENTER_MS = 180;
const LEAVE_MS = 140;

/** The life of an Overlay over Settings & Feeds, the Feed drawer or Add feed
 * (#157). It takes its own overlay-history entry, so Back closes it and
 * leaves Settings open. Closing returns focus at once to `returnFocus`, such
 * as the row that opened it, and then unmounts it with `onClosed`. It is an
 * occasional surface: each change asks `mayAnimate` whether it may move.
 * A pointer or a finger enters it over 180ms ease-out, as `entrance` says for
 * the phone layout or the desktop one, with its scrim fading in, and fades it
 * out over 140ms; a key or reduced motion opens and closes it in place. */
export function createFeedsOverlay(options: {
  layer: () => HTMLElement;
  /** The Overlay itself, which enters as `entrance` says. */
  surface: () => HTMLElement;
  mayAnimate(): boolean;
  entrance(phone: boolean): Keyframe[];
  returnFocus(): HTMLElement | undefined;
  onClosed(): void;
}) {
  const [leaving, setLeaving] = createSignal(false);
  let inHistory = false;
  let motion: Animation[] = [];
  let scrimPressed = false;
  const moves = () =>
    options.mayAnimate() &&
    !window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  const stop = () => {
    for (const animation of motion) animation.cancel();
    motion = [];
  };

  const close = () => {
    if (leaving()) return;
    setLeaving(true);
    if (inHistory) {
      inHistory = false;
      closeOverlay("feeds-dialog");
    }
    options.returnFocus()?.focus();
    stop();
    if (!moves()) {
      options.onClosed();
      return;
    }
    const exit = options.layer().animate([{ opacity: 1 }, { opacity: 0 }], {
      duration: LEAVE_MS,
      easing: "ease-out",
      fill: "forwards",
    });
    motion = [exit];
    exit.finished.then(options.onClosed, () => undefined);
  };

  // Escape pressed while it fades out is still its own: its history entry is
  // gone, so the key would otherwise close Settings behind it (#156).
  const swallowEscape = (event: KeyboardEvent) => {
    if (event.key !== "Escape" || !leaving()) return;
    event.preventDefault();
    event.stopPropagation();
  };
  window.addEventListener("keydown", swallowEscape, true);
  onCleanup(() => window.removeEventListener("keydown", swallowEscape, true));

  onMount(() => {
    pushOverlay("feeds-dialog", close);
    inHistory = true;
    if (!moves()) return;
    const layer = options.layer();
    const timing = { duration: ENTER_MS, easing: "ease-out" };
    motion = [
      options
        .surface()
        .animate(
          options.entrance(window.matchMedia(phoneViewportQuery).matches),
          timing,
        ),
      layer.animate(
        [
          { backgroundColor: "transparent" },
          { backgroundColor: getComputedStyle(layer).backgroundColor },
        ],
        timing,
      ),
    ];
  });

  onCleanup(() => {
    // An exit cut short by the next Overlay never closes that one.
    stop();
    if (inHistory) closeOverlay("feeds-dialog");
  });

  createEffect(() => {
    options.layer().inert = leaving();
  });

  return {
    leaving,
    close,
    /** The scrim closes it on a click that both starts and ends on it:
     * closing on the press would hand the rest of the click to the row
     * under it, as the header's sheets close (HeaderSheet). */
    scrim: {
      onPointerDown(event: PointerEvent) {
        scrimPressed = event.target === event.currentTarget;
      },
      onClick(event: MouseEvent) {
        if (scrimPressed && event.target === event.currentTarget) close();
        scrimPressed = false;
      },
    },
  };
}
