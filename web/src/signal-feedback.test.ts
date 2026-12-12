import { describe, expect, it } from "vitest";
import {
  type ActionBand,
  actionBandRow,
  bandFit,
  buryDisabled,
  clusterActions,
  keepActionLabel,
  nextSignalNotice,
  signalActionLabel,
  signalWhy,
  spokenSignal,
} from "./signal-feedback";

describe("cell feedback", () => {
  it.each([
    [1, false, "More like this from tomorrow"],
    [-1, false, "Fewer like this · undo"],
    [1, true, "More like this story's lead from tomorrow"],
    [-1, true, "Fewer like this story's lead · undo"],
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
    expect(clusterActions("S")).toEqual(["boost", "bury"]);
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

  it("counts whole buttons, gapped from each other, clear of the band's end", () => {
    expect(bandFit(band(0), 7 + 4 * 31 - 5)).toBe(4);
    expect(bandFit(band(0), 7 + 4 * 31 - 6)).toBe(3);
    expect(bandFit(band(0), 7 + 25)).toBe(0);
    // A corner that starts left of the row holds no button, not fewer.
    expect(bandFit(band(0), 3)).toBe(0);
  });

  it("shows the full row wherever its band holds it", () => {
    expect(actionBandRow(band(7 + 4 * 31 - 5), 4, 2)).toEqual({
      compact: false,
      drop: false,
    });
  });

  it("goes compact wherever the band can't hold the full row", () => {
    expect(actionBandRow(band(7 + 4 * 31 - 6), 4, 2)).toEqual({
      compact: true,
      drop: false,
    });
    // An S cell's full row is two buttons, so a narrow S goes compact too.
    expect(actionBandRow(band(7 + 26), 2, 1)).toEqual({
      compact: true,
      drop: false,
    });
  });

  it("wraps a compact row the band can't hold either", () => {
    expect(actionBandRow(band(7 + 2 * 31 - 5, 200), 4, 3)).toEqual({
      compact: true,
      perLine: 2,
      drop: false,
    });
  });

  it("drops the row a line where its own line holds no button", () => {
    expect(actionBandRow(band(7 + 25, 7 + 2 * 31 - 5), 4, 2)).toEqual({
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
