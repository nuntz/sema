import { compactHeaderMaxWidth } from "../viewport";

/**
 * How the grid header fits its row (#191): within each layout the width steps
 * choose, it gives up space in a fixed order until every control fits, so
 * nothing runs off the edge.
 *
 * 1. From 860px only, while Search is open, the order, Window and Unread
 *    controls leave the row; the Archive, which has none, skips this step.
 * 2. The Scope's name shrinks, down to its floor (`scopeNameFloor`).
 * 3. The theme toggle moves into More.
 * 4. Archive moves into More.
 * 5. Feeds & settings moves into More.
 *
 * Search, More and the Scope control never leave the row. The module is pure:
 * the header measures each part and applies what it returns.
 */

/** The fewest characters of a Scope's name the header shows. */
export const scopeNameFloor = 10;

/** The most characters of a Scope's name the header shows, however much
 * room it has; past it the name ends in an ellipsis. */
export const scopeNameMax = 32;

/** What moves into More, in the order it moves. */
export const moreOrder = ["theme", "archive", "settings"] as const;
export type MoreControl = (typeof moreOrder)[number];

/** The row's widths, in px, each part with the gap it brings. */
export interface HeaderRowWidths {
  /** The viewport's width, which decides whether step 1 applies. */
  viewport: number;
  /** The room the row has: the header's width inside its padding. */
  row: number;
  /** Everything that neither leaves nor shrinks: the brand, the spacer's
   * least width, Search at its open or closed width, the Scope control
   * without its name, and any other control the steps don't touch. */
  fixed: number;
  searchOpen: boolean;
  /** The order, Window and Unread controls; 0 where the row has none. */
  segments: number;
  /** The Scope's name, when a Scope is set: its width whole (up to
   * `scopeNameMax` characters) and at `scopeNameFloor` characters. */
  name?: { whole: number; floor: number };
  theme: number;
  archive: number;
  settings: number;
  /** More's button, which shows once anything has moved into it. */
  more: number;
}

export interface HeaderFit {
  /** Whether the order, Window and Unread controls left the row (step 1). */
  segmentsOut: boolean;
  /** The controls in More, in `moreOrder`. */
  moved: MoreControl[];
  /** The width the Scope's name takes, when a Scope is set. */
  nameWidth?: number;
}

export function fitHeaderRow(widths: HeaderRowWidths): HeaderFit {
  const whole = widths.name?.whole ?? 0;
  const floor = Math.min(whole, widths.name?.floor ?? 0);
  /** The room left for the name with the segments out or in and `moved` in More. */
  const room = (segmentsOut: boolean, moved: MoreControl[]) =>
    widths.row -
    widths.fixed -
    (segmentsOut ? 0 : widths.segments) -
    moreOrder
      .filter((control) => !moved.includes(control))
      .reduce((sum, control) => sum + widths[control], 0) -
    (moved.length ? widths.more : 0);
  const result = (segmentsOut: boolean, moved: MoreControl[]): HeaderFit => ({
    segmentsOut,
    moved,
    nameWidth: widths.name
      ? Math.max(floor, Math.min(whole, room(segmentsOut, moved)))
      : undefined,
  });

  if (room(false, []) >= whole) return result(false, []);
  // In the Archive the segments' slot holds the Archive control, which counts
  // as fixed: with no segments there is no step 1.
  const segmentsOut =
    widths.searchOpen &&
    widths.viewport >= compactHeaderMaxWidth &&
    widths.segments > 0;
  if (segmentsOut && room(true, []) >= whole) return result(true, []);
  const moved: MoreControl[] = [];
  for (const control of moreOrder) {
    if (room(segmentsOut, moved) >= floor) break;
    moved.push(control);
  }
  return result(segmentsOut, moved);
}
