import { feedbackEligibility } from "./feedback";
import type { Item } from "./types";

export type SignalValue = -1 | 0 | 1;
/** A Signal line's copy. Its `short` form is the one a bottom line takes
 * where the full form doesn't fit, rather than an ellipsis (#181). */
export function signalWhy(
  value: SignalValue,
  story = false,
  form: "full" | "short" = "full",
): string {
  if (!value) return "";
  if (form === "short") return value === 1 ? "More like this" : "Fewer · undo";
  return value === 1
    ? story
      ? "More like this Story's Lead from tomorrow"
      : "More like this from tomorrow"
    : story
      ? "Fewer like this Story's Lead · undo"
      : "Fewer like this · undo";
}
export function buryDisabled(item: Pick<Item, "hearted">): boolean {
  return !feedbackEligibility(item).bury;
}
/** The Signal as an Open label's suffix, since a cell's marker is aria-hidden. */
export function spokenSignal(value: SignalValue): string {
  return value === 1 ? ", boosted" : value === -1 ? ", buried" : "";
}
/** Why a Kept Item's Bury is disabled, wherever Bury shows. */
export const keptBuryLabel = "Kept Items can't be buried";
/** Keep's name, with its key and state, as Boost's and Bury's carry theirs. */
export function keepActionLabel(kept: boolean): string {
  return kept ? "Kept (f to unkeep)" : "Keep (f)";
}
export function signalActionLabel(
  value: SignalValue,
  action: "boost" | "bury",
  kept: boolean,
): string {
  if (action === "bury" && kept) return keptBuryLabel;
  return action === "boost"
    ? value === 1
      ? "Boosted (+ to undo)"
      : "Boost (+)"
    : value === -1
      ? "Buried (− to undo)"
      : "Bury (−)";
}
/**
 * The measured band (#179): the room a cell's action row has on a line, from
 * its first button's left edge (`start`) to the first thing beside it on that
 * line (the corner, the Peek, a video's Play) or, with nothing there, the
 * cell's edge less the row's own inset (`end`). Buttons keep their gap from
 * each other and, past the first, from that end (`bandFit`). `first` is the
 * row's own line; `next` is the line under it, where a wrapped row continues.
 * `trail` is the right edge of a Kept marker that follows the full row on its
 * line (a desktop S text cell's), which keeps the same gap before the end, so
 * the full row shows only where the marker fits too.
 */
export interface ActionBand {
  start: number;
  first: number;
  next: number;
  button: number;
  gap: number;
  trail?: number;
}
/**
 * Whole buttons that fit on a band line ending at `end`; may be none. Every
 * button after the first keeps a full gap from that end, so no control meets
 * the corner. The first stays wherever it clears the end at all, so the row
 * drops a line only where even one button would touch it.
 */
export function bandFit(band: ActionBand, end: number): number {
  const room = end - band.start;
  const gapped = Math.floor(room / (band.button + band.gap));
  return gapped > 0 ? gapped : room > band.button ? 1 : 0;
}
/** Whether two measured bands are the same, so an unchanged measure doesn't
 * re-lay the row. */
export function sameBand(a: ActionBand | undefined, b: ActionBand | undefined) {
  return (
    a === b ||
    (!!a &&
      !!b &&
      a.start === b.start &&
      a.first === b.first &&
      a.next === b.next &&
      a.button === b.button &&
      a.gap === b.gap &&
      a.trail === b.trail)
  );
}
/**
 * How a cell's action row sits in its measured band, for any cell type at any
 * width. Where the band holds the full row, and a Kept marker that follows it
 * (`trail`), it shows; where it can't, the row goes compact (the pressed
 * markers beside More, a pressed Keep in the marker's place). Where even that is too
 * long, it wraps, `perLine` buttons to a line, and where the row's own line
 * holds none, the whole row drops a line (`drop`). The corner never gives way,
 * and the grid's rows are never repacked.
 */
export function actionBandRow(
  band: ActionBand | undefined,
  full: number,
  compact: number,
): { compact: boolean; perLine?: number; drop: boolean } {
  if (!band) return { compact: false, drop: false };
  const first = bandFit(band, band.first);
  const trailFits =
    band.trail === undefined || band.trail + band.gap <= band.first;
  if (first >= full && trailFits) return { compact: false, drop: false };
  if (first >= compact) return { compact: true, drop: false };
  if (first > 0) return { compact: true, perLine: first, drop: false };
  // A line under the band always takes a button: past that, the cell is
  // narrower than one.
  return {
    compact: true,
    perLine: Math.max(1, bandFit(band, band.next)),
    drop: true,
  };
}
/** A cell's full action row. An S cell's holds no Keep but keeps More,
 * which holds the rest (#179). */
export function clusterActions(size: "S" | "M" | "L") {
  return size === "S"
    ? (["boost", "bury", "more"] as const)
    : (["boost", "bury", "keep", "more"] as const);
}
export interface SignalNotice {
  id: number;
  itemID: string;
  value: SignalValue;
  text: string;
  undo: boolean;
}
// Each action produces a single replacement; counts are shared across all surfaces.
export function nextSignalNotice(
  count: number,
  id: number,
  itemID: string,
  value: SignalValue,
): SignalNotice | undefined {
  if (count >= 5) return undefined;
  return {
    id,
    itemID,
    value,
    text:
      value === 0
        ? "Back to normal."
        : value === 1
          ? "Boosted. Sizes change from tomorrow."
          : "Buried. Sizes change from tomorrow.",
    undo: value !== 0,
  };
}
