import { redditPrimaryRoute } from "../reddit-item";
import type { Item } from "../types";

/** The ID `delta` places from `current` in `ids`, held at either end; from an
 * ID the list doesn't hold, it steps from the first. Search's results and
 * Similar's cells move their focus by it (#147). */
export function stepMatch(
  ids: readonly string[],
  current: string,
  delta: number,
): string | undefined {
  if (ids.length === 0) return undefined;
  const from = Math.max(0, ids.indexOf(current));
  return ids[Math.max(0, Math.min(ids.length - 1, from + delta))];
}

/** Enter on a result or Similar cell: an Item whose primary route is external
 * opens its Original in a new tab, as the cell's Open link does, and any
 * other opens its reader. */
export function openMatchByKey(
  item: Item,
  actions: { onExternalOpen(item: Item): void; onOpen(item: Item): void },
) {
  const route = redditPrimaryRoute(item);
  if (route.kind === "external") {
    actions.onExternalOpen(item);
    window.open(route.url, "_blank", "noopener,noreferrer");
  } else actions.onOpen(item);
}

/** Moves focus at once to the cell for `id` under `root`, so a key pressed
 * straight after reaches it, and scrolls it only as far as it must. */
export function focusMatchCell(
  root: HTMLElement,
  attribute: "data-search-id" | "data-similar-id",
  id: string,
) {
  const cell = root.querySelector<HTMLElement>(
    `[${attribute}="${CSS.escape(id)}"]`,
  );
  cell?.focus({ preventScroll: true });
  cell?.scrollIntoView({ block: "nearest", inline: "nearest" });
}
