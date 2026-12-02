/** What Tab stops at inside a sheet or Overlay: its enabled buttons and its
 * links, such as an external Item's Open and a Reddit Item's discussion. */
const tabStops = "button:not(:disabled), a[href]";

/** Keeps Tab inside an open sheet: Tab from its last stop wraps to its first,
 * Shift+Tab from its first wraps to its last, and either from outside the
 * sheet, or from the sheet itself, lands inside it. Other keys pass. */
export function keepTabInside(
  panel: HTMLElement | undefined,
  event: KeyboardEvent,
) {
  if (event.key !== "Tab" || !panel) return;
  const stops = Array.from(panel.querySelectorAll<HTMLElement>(tabStops));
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
