import { describe, expect, it } from "vitest";
import {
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
