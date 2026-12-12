import { feedbackEligibility } from "./feedback";
import type { Item } from "./types";

export type SignalValue = -1 | 0 | 1;
export function signalWhy(value: SignalValue, story = false): string {
  if (!value) return "";
  return value === 1
    ? story
      ? "More like this story's lead from tomorrow"
      : "More like this from tomorrow"
    : story
      ? "Fewer like this story's lead · undo"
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
// A cell narrower than this can't fit the full feedback row beside the
// corner's age or time-left marker and the Peek, so feedback moves into More:
// on a photo always, on a text-only cell while the time-left marker shares
// its band (#95).
export const fullActionRowWidth = 260;
export function clusterActions(size: "S" | "M" | "L") {
  return size === "S"
    ? (["boost", "bury"] as const)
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
