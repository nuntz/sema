import { describe, expect, it } from "vitest";
import {
  type ActionBand,
  actionBandRow,
  bandFit,
  buryDisabled,
  clusterActions,
  keepActionLabel,
  nextSignalNotice,
  sameBand,
  signalActionLabel,
  signalWhy,
  spokenSignal,
} from "./signal-feedback";

describe("cell feedback", () => {
  it.each([
    [1, false, "More like this from tomorrow"],
    [-1, false, "Fewer like this · undo"],
    [1, true, "More like this Story's Lead from tomorrow"],
    [-1, true, "Fewer like this Story's Lead · undo"],
    [0, false, ""],
    [0, true, ""],
  ] as const)("uses reader copy for %s, story=%s", (value, story, text) => {
    expect(signalWhy(value, story)).toBe(text);
    expect(signalWhy(value, story, "full")).toBe(text);
  });
  // The short form a Signal line takes where its full form doesn't fit,
  // rather than an ellipsis (#181); a Story's is an Item's.
  it.each([
    [1, false, "More like this"],
    [-1, false, "Fewer · undo"],
    [1, true, "More like this"],
    [-1, true, "Fewer · undo"],
    [0, false, ""],
    [0, true, ""],
  ] as const)("shortens %s, story=%s, to %j", (value, story, text) => {
    expect(signalWhy(value, story, "short")).toBe(text);
  });
  it("speaks a Signal in an Open label and leaves neutral silent", () => {
    expect(
      [-1, 0, 1].map((value) => spokenSignal(value as -1 | 0 | 1)),
    ).toEqual([", buried", "", ", boosted"]);
  });
  it("fits the action cluster to the cell size", () => {
    // An S cell holds no Keep, but keeps More, so a mouse reaches every
    // action from it (#179).
    expect(clusterActions("S")).toEqual(["boost", "bury", "more"]);
    for (const size of ["M", "L"] as const)
      expect(clusterActions(size)).toEqual(["boost", "bury", "keep", "more"]);
  });
  it("blocks Bury for Kept Items and explains the disabled action", () => {
    expect(buryDisabled({ hearted: true })).toBe(true);
    expect(buryDisabled({ hearted: false })).toBe(false);
    // Running copy capitalises glossary nouns (DESIGN.md, Voice; #184).
    expect(signalActionLabel(1, "bury", true)).toBe(
      "Kept Items can't be buried",
    );
    expect(signalActionLabel(0, "boost", false)).toBe("Boost (+)");
    expect(signalActionLabel(1, "boost", true)).toBe("Boosted (+ to undo)");
    expect(signalActionLabel(0, "bury", false)).toBe("Bury (−)");
    expect(signalActionLabel(-1, "bury", false)).toBe("Buried (− to undo)");
  });
  it("names Keep with its key and its state, as Boost and Bury are (#184)", () => {
    expect(keepActionLabel(false)).toBe("Keep (f)");
    expect(keepActionLabel(true)).toBe("Kept (f to unkeep)");
  });
});

describe("measured action band", () => {
  // 26px buttons 5px apart from a 7px inset: each button takes 31px.
  const band = (first: number, next = first): ActionBand => ({
    start: 7,
    first,
    next,
    button: 26,
    gap: 5,
  });

  it("counts whole buttons, each a gap clear of the next and of the band's end", () => {
    // Every button after the first keeps a full gap before the corner.
    expect(bandFit(band(0), 7 + 4 * 31)).toBe(4);
    expect(bandFit(band(0), 7 + 4 * 31 - 1)).toBe(3);
    // A second button with less than a gap before the end doesn't fit.
    expect(bandFit(band(0), 7 + 31 + 26 + 4)).toBe(1);
    expect(bandFit(band(0), 7 + 31 + 26 + 5)).toBe(2);
    // The first button stays wherever it clears the end at all…
    expect(bandFit(band(0), 7 + 26.5)).toBe(1);
    // …and none fits where it would sit flush against it.
    expect(bandFit(band(0), 7 + 26)).toBe(0);
    // A corner that starts left of the row holds no button, not fewer.
    expect(bandFit(band(0), 3)).toBe(0);
  });

  it("shows the full row wherever its band holds it", () => {
    expect(actionBandRow(band(7 + 4 * 31), 4, 2)).toEqual({
      compact: false,
      drop: false,
    });
  });

  it("goes compact wherever the band can't hold the full row", () => {
    expect(actionBandRow(band(7 + 4 * 31 - 1), 4, 2)).toEqual({
      compact: true,
      drop: false,
    });
    // An S cell's full row is three buttons, so a narrow S goes compact too.
    expect(actionBandRow(band(7 + 2 * 31), 3, 1)).toEqual({
      compact: true,
      drop: false,
    });
  });

  it("counts a Kept marker that follows the full row on its line", () => {
    // An S text cell's three 24px buttons, its marker after them (#179).
    const s = (first: number): ActionBand => ({
      start: 7,
      first,
      next: first,
      button: 24,
      gap: 5,
      trail: 7 + 3 * 29 + 14,
    });
    // The full row and its marker, a gap clear of the band's end.
    expect(actionBandRow(s(7 + 3 * 29 + 14 + 5), 3, 2)).toEqual({
      compact: false,
      drop: false,
    });
    // Room for the three buttons alone goes compact: the pressed Keep beside
    // More, with no marker of its own.
    expect(actionBandRow(s(7 + 3 * 29 + 14 + 4), 3, 2)).toEqual({
      compact: true,
      drop: false,
    });
    expect(actionBandRow(s(7 + 3 * 29), 3, 2)).toEqual({
      compact: true,
      drop: false,
    });
  });

  it("wraps a compact row the band can't hold either", () => {
    expect(actionBandRow(band(7 + 2 * 31, 200), 4, 3)).toEqual({
      compact: true,
      perLine: 2,
      drop: false,
    });
    // A second button with less than a gap before the corner wraps under
    // the first.
    expect(actionBandRow(band(7 + 31 + 26 + 4, 200), 4, 2)).toEqual({
      compact: true,
      perLine: 1,
      drop: false,
    });
  });

  it("keeps a first button that clears the corner on its line", () => {
    expect(actionBandRow(band(7 + 26.5, 200), 2, 1)).toEqual({
      compact: true,
      drop: false,
    });
  });

  it("drops the row a line where its own line holds no button", () => {
    // A first button flush against the corner would meet it.
    expect(actionBandRow(band(7 + 26, 7 + 2 * 31), 4, 2)).toEqual({
      compact: true,
      perLine: 2,
      drop: true,
    });
    // A line under the band always takes a button.
    expect(actionBandRow(band(7, 7), 2, 2)).toEqual({
      compact: true,
      perLine: 1,
      drop: true,
    });
  });

  it("tells an unchanged measure from a changed one", () => {
    expect(sameBand(band(100), band(100))).toBe(true);
    expect(sameBand(undefined, undefined)).toBe(true);
    expect(sameBand(band(100), undefined)).toBe(false);
    for (const field of [
      "start",
      "first",
      "next",
      "button",
      "gap",
      "trail",
    ] as const)
      expect(sameBand(band(100), { ...band(100), [field]: 99 })).toBe(false);
  });

  it("shows the full row until the band is measured", () => {
    expect(actionBandRow(undefined, 4, 2)).toEqual({
      compact: false,
      drop: false,
    });
  });
});

describe("first-five feedback", () => {
  it("shows the first five actions and retires at the lifetime limit", () => {
    for (let count = 0; count < 5; count++)
      expect(nextSignalNotice(count, count, "item", 1)?.text).toBe(
        "Boosted. Sizes change from tomorrow.",
      );
    expect(nextSignalNotice(5, 6, "item", -1)).toBeUndefined();
    expect(nextSignalNotice(20, 7, "item", 1)).toBeUndefined();
  });
  it("replaces feedback with the latest item and action, never a stack", () => {
    let notice = nextSignalNotice(0, 1, "first", 1);
    notice = nextSignalNotice(1, 2, "second", -1);
    expect(notice).toEqual({
      id: 2,
      itemID: "second",
      value: -1,
      text: "Buried. Sizes change from tomorrow.",
      undo: true,
    });
    notice = nextSignalNotice(2, 3, "second", 0);
    expect(notice).toEqual({
      id: 3,
      itemID: "second",
      value: 0,
      text: "Back to normal.",
      undo: false,
    });
  });
  it("never offers another Undo after returning to neutral", () => {
    expect(nextSignalNotice(1, 2, "boosted-item", 0)?.undo).toBe(false);
    expect(nextSignalNotice(3, 4, "buried-item", 0)?.undo).toBe(false);
  });
});
