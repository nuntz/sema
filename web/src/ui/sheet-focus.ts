/** Keeps Tab inside an open sheet: Tab from its last enabled button wraps to
 * its first, Shift+Tab from its first wraps to its last, and either from
 * outside the sheet lands inside it. Other keys pass. */
export function keepTabInside(
  panel: HTMLElement | undefined,
  event: KeyboardEvent,
) {
  if (event.key !== "Tab" || !panel) return;
  const buttons = Array.from(
    panel.querySelectorAll<HTMLButtonElement>("button:not(:disabled)"),
  );
  const first = buttons[0],
    last = buttons.at(-1);
  const inside = panel.contains(document.activeElement);
  if (event.shiftKey && (!inside || document.activeElement === first)) {
    event.preventDefault();
    last?.focus();
  } else if (!event.shiftKey && (!inside || document.activeElement === last)) {
    event.preventDefault();
    first?.focus();
  }
}
