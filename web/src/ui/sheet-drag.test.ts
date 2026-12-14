import { describe, expect, it } from "vitest";
import {
  beginSheetDrag,
  sheetDragOffset,
  shouldDismissLightbox,
  shouldDismissSheet,
} from "./sheet-drag";

const touchDrag = () => {
  const gesture = beginSheetDrag("touch", 100, 0, 0);
  if (!gesture) throw new Error("touch drag should start");
  return gesture;
};

describe("bottom-sheet drag", () => {
  it("dismisses past thirty percent of the sheet height", () => {
    expect(shouldDismissSheet(touchDrag(), 220, 1_000, 400)).toBe(true);
  });

  it("dismisses a short, fast downward flick", () => {
    expect(shouldDismissSheet(touchDrag(), 140, 60, 400)).toBe(true);
  });

  // A flick a phone reads as a throw, about 0.11 px/ms, dismisses; a slower
  // short drag springs back.
  it("dismisses a flick of 0.12 px/ms and keeps a drag of 0.1 px/ms", () => {
    expect(shouldDismissSheet(touchDrag(), 136, 300, 400)).toBe(true);
    expect(shouldDismissSheet(touchDrag(), 130, 300, 400)).toBe(false);
  });

  it("rubber-bands upward movement and caps it at 24px", () => {
    expect(sheetDragOffset(touchDrag(), 50)).toBe(-10);
    expect(sheetDragOffset(touchDrag(), -100)).toBe(-24);
  });

  it("ignores non-touch pointers and content that is already scrolled", () => {
    expect(beginSheetDrag("mouse", 100, 0, 0)).toBeUndefined();
    expect(beginSheetDrag("touch", 100, 0, 1)).toBeUndefined();
  });
});

describe("Peek drag down", () => {
  // A touch that catches the image springing back goes on from where it was
  // caught: the distance counts from there, the speed only the finger's.
  it("dismisses past 120px counted from where the touch caught the image", () => {
    expect(shouldDismissLightbox(touchDrag(), 160, 1_000, 60)).toBe(true);
    expect(shouldDismissLightbox(touchDrag(), 150, 1_000, 60)).toBe(false);
  });

  it("keeps a slow drag from a caught image, however far it was caught", () => {
    expect(shouldDismissLightbox(touchDrag(), 110, 1_000, 100)).toBe(false);
  });
});
