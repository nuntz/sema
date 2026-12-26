// Theme colours the specs check rendered pages against, kept here once
// (DESIGN.md's tokens). A token change then edits this file and no spec, so
// scripts/burn-in.sh, which repeats every edited spec, stays on the specs whose
// tests changed (#173 retro).

/** Alarm as computed text colour: `alarm`, and `alarm-deep` on Proof Paper. */
export const alarm = {
  dark: "rgb(255, 95, 109)",
  light: "rgb(187, 44, 57)",
} as const;

/** Marker Lime as a computed colour (`--accent-loud`), the same in both
 * themes. */
export const markerLime = "rgb(214, 242, 75)";

/** Media chrome's ink over a photo (`--media-fg-primary`, Print White), the
 * same in both themes (the Dark Frame Rule). */
export const mediaInk = "rgb(244, 242, 238)";

/** theme-color over a screen with no chrome on top: the page (`--bg`). */
export const pageThemeColor = { light: "#edebe6", dark: "#0b0c0e" } as const;

/** theme-color under the app's chrome. */
export const chromeThemeColor = { light: "#14161a", dark: "#0b0c0e" } as const;

/** The backing a decoded Peek image sits on (`--media-image-backing`, Proof
 * Paper), the same in both themes. */
export const proofPaper = "rgb(237, 235, 230)";
