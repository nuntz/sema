import { countItems } from "../count-label";
import { ITEM_WINDOWS, type ItemWindow } from "../item-view";
import type { Order } from "../types";

function windowLabel(window: ItemWindow): string {
  return (
    ITEM_WINDOWS.find((option) => option.value === window)?.label ?? window
  );
}

/**
 * Header summary: only the departures the user chose from the launch defaults
 * (Front Page, All, unread only). Empty at the defaults, so the summary is
 * just its icon and count. A Feed Scope forces Latest, which is no departure,
 * so with `orderLocked` the order is not named: the filter sheet says why it
 * is locked.
 */
export function filterSummaryLabel(
  order: Order,
  window: ItemWindow,
  unreadOnly: boolean,
  orderLocked: boolean,
): string {
  const parts: string[] = [];
  if (order === "chrono" && !orderLocked) parts.push("Latest");
  if (window !== "all") parts.push(windowLabel(window));
  if (!unreadOnly) parts.push("With read");
  return parts.join(" · ");
}

/** Full-sentence accessible name for the header summary button. It holds the
 * visible label's words, "With read" included. */
export function filterSummaryDescription(
  order: Order,
  window: ItemWindow,
  unreadOnly: boolean,
  count: number | undefined,
): string {
  const items = count === undefined ? "counting" : countItems(count);
  return [
    `Filter: ${order === "chrono" ? "Latest" : "Front Page"}`,
    `Window: ${windowLabel(window)}`,
    unreadOnly ? "Unread only" : "With read Items included",
    items,
  ].join(", ");
}

/**
 * Whether a departure the summary names is hidden because its words yielded
 * to the Scope's name: the label, `shownWidth` wide, needs `neededWidth`.
 */
export function hidesDeparture(
  label: string,
  shownWidth: number,
  neededWidth: number,
): boolean {
  return label !== "" && neededWidth > shownWidth;
}

/**
 * Reports, as the row's room and the label's words change, whether the
 * summary's label hides a departure. Returns a cleanup, which reports none.
 */
export function watchHiddenDeparture(
  label: HTMLElement,
  report: (hidden: boolean) => void,
): () => void {
  const measure = () =>
    report(
      hidesDeparture(
        label.textContent ?? "",
        label.clientWidth,
        label.scrollWidth,
      ),
    );
  const resize = new ResizeObserver(measure);
  resize.observe(label);
  const words = new MutationObserver(measure);
  words.observe(label, { characterData: true, childList: true, subtree: true });
  return () => {
    resize.disconnect();
    words.disconnect();
    report(false);
  };
}
