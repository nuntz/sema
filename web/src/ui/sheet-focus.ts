import { keyOwnership } from "./overlay-history";

/** What Tab stops at inside a sheet, Overlay or dialog: its enabled buttons
 * and form fields, such as the Feeds drawer's Name and the keymap's checkbox,
 * its links, such as an external Item's Open and a Reddit Item's discussion,
 * and anything else made a stop, such as an image that opens the Peek, that
 * render; a Similar cell's action row, hidden under touch, holds none. */
const tabStops = ["button", "input", "select", "textarea"]
  .map((control) => `${control}:not(:disabled)`)
  .concat("a[href]", '[tabindex]:not([tabindex="-1"])')
  .join(", ");

/** Keeps Tab inside an open sheet: Tab from its last stop wraps to its first,
 * Shift+Tab from its first wraps to its last, and either from outside the
 * sheet, or from the sheet itself, lands inside it. Other keys pass. */
export function keepTabInside(
  panel: HTMLElement | undefined,
  event: KeyboardEvent,
) {
  if (event.key !== "Tab" || !panel) return;
  const stops = Array.from(
    panel.querySelectorAll<HTMLElement>(tabStops),
  ).filter((stop) => stop.getClientRects().length > 0);
  const first = stops[0],
    last = stops.at(-1);
  const active = document.activeElement;
  const inside = active !== panel && panel.contains(active);
  if (event.shiftKey && (!inside || active === first)) {
    event.preventDefault();
    last?.focus();
  } else if (!event.shiftKey && (!inside || active === last)) {
    event.preventDefault();
    first?.focus();
  }
}

/** Whether keyboard help lies over every sheet, so a sheet's own keys, its
 * Escape and its Tab, wait until help closes (#208). */
export const underKeyboardHelp = () =>
  keyOwnership().overlays.at(-1) === "keyboard-help";
