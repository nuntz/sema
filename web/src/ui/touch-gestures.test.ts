import { describe, expect, it } from "vitest";
import {
  beginLongPress,
  beginSwipe,
  LONG_PRESS_MS,
  longPressReady,
  moveLongPress,
  moveSwipe,
  panelOffset,
  swipeCommit,
  swipeOffset,
} from "./touch-gestures";

describe("reader swipe", () => {
  /** A drag from `from` to `to` in `steps` even moves, one each `stepMs`. */
  function drag(from: number, to: number, steps: number, stepMs: number) {
    const gesture = beginSwipe(from, 100, 0, 390);
    for (let step = 1; step <= steps; step++)
      moveSwipe(
        gesture,
        from + ((to - from) * step) / steps,
        100,
        step * stepMs,
      );
    return gesture;
  }

  it("axis-locks after 10px and lets vertical scroll win", () => {
    const gesture = beginSwipe(100, 100, 0, 390);
    expect(moveSwipe(gesture, 105, 106, 10)).toBe("pending");
    expect(moveSwipe(gesture, 106, 114, 20)).toBe("vertical");
    moveSwipe(gesture, 20, 114, 30);
    expect(swipeCommit(gesture, 100, 390)).toBeUndefined();
  });

  it("commits Next on 35% of the width, however slow", () => {
    // 300px at 0.15px/ms, the drag that used to snap back (#204).
    const slow = drag(340, 40, 20, 100);
    expect(swipeCommit(slow, 2_000, 390)).toBe("next");

    const short = drag(340, 210, 13, 100);
    expect(swipeCommit(short, 1_300, 390)).toBeUndefined();
  });

  it("commits Next on a flick as it lifts, whatever came before", () => {
    // 40px slowly, then 60px in the last 60ms.
    const gesture = drag(300, 260, 4, 250);
    moveSwipe(gesture, 230, 100, 1_030);
    moveSwipe(gesture, 200, 100, 1_060);
    expect(swipeCommit(gesture, 1_060, 390)).toBe("next");
  });

  it("does not commit a fast drag that rests before it lifts", () => {
    const gesture = drag(300, 200, 4, 20);
    expect(swipeCommit(gesture, 80, 390)).toBe("next");
    expect(swipeCommit(gesture, 400, 390)).toBeUndefined();
  });

  it("keeps browser edge swipes and rubber-bands unavailable directions", () => {
    const edge = beginSwipe(20, 100, 0, 390);
    expect(edge.eligible).toBe(false);
    const gesture = beginSwipe(100, 100, 0, 390);
    moveSwipe(gesture, 120, 100, 10);
    expect(panelOffset(gesture, 180, 390)).toBe(80);

    const unavailable = beginSwipe(100, 100, 0, 390);
    moveSwipe(unavailable, 80, 100, 10);
    expect(swipeOffset(unavailable, 0, false)).toBe(-16);
    expect(swipeOffset(unavailable, 0, true)).toBe(-100);
  });

  it("uses right swipes to close rather than move to the previous item", () => {
    const gesture = drag(100, 300, 4, 50);
    expect(swipeCommit(gesture, 200, 390)).toBe("close");
  });

  it("snaps back below the close threshold", () => {
    const gesture = drag(100, 220, 10, 100);
    expect(swipeCommit(gesture, 1_000, 400)).toBeUndefined();
  });

  it("commits close by distance or fast rightward velocity", () => {
    expect(swipeCommit(drag(100, 240, 10, 100), 1_000, 400)).toBe("close");
    expect(swipeCommit(drag(100, 170, 3, 20), 60, 400)).toBe("close");
  });

  it("does not commit a twitch, however fast, short of 60px", () => {
    // 12px in 20ms locks the axis and lifts at 0.6px/ms (#204).
    expect(swipeCommit(drag(200, 188, 2, 10), 20, 390)).toBeUndefined();
    expect(swipeCommit(drag(200, 212, 2, 10), 20, 390)).toBeUndefined();
    expect(swipeCommit(drag(200, 141, 3, 10), 30, 390)).toBeUndefined();
    expect(swipeCommit(drag(200, 140, 3, 10), 30, 390)).toBe("next");
    expect(swipeCommit(drag(100, 159, 3, 10), 30, 390)).toBeUndefined();
    expect(swipeCommit(drag(100, 160, 3, 10), 30, 390)).toBe("close");
  });

  it("snaps back when the lift flicks against the drag", () => {
    const gesture = drag(100, 160, 6, 100);
    moveSwipe(gesture, 120, 100, 660);
    expect(swipeCommit(gesture, 660, 390)).toBeUndefined();
  });

  it("reserves both edges for browser history gestures", () => {
    for (const x of [0, 20, 23, 367, 380, 390]) {
      const edge = beginSwipe(x, 100, 0, 390);
      expect(moveSwipe(edge, x + 160, 100, 100)).toBe("pending");
      expect(panelOffset(edge, x + 160, 390)).toBe(0);
      expect(swipeCommit(edge, 200, 390)).toBeUndefined();
    }
    expect(beginSwipe(24, 100, 0, 390).eligible).toBe(true);
    expect(beginSwipe(366, 100, 0, 390).eligible).toBe(true);
  });

  it("does not close after the gesture locks vertically", () => {
    const gesture = beginSwipe(100, 100, 0, 390);
    expect(moveSwipe(gesture, 104, 115, 10)).toBe("vertical");
    moveSwipe(gesture, 300, 115, 100);
    expect(swipeCommit(gesture, 100, 390)).toBeUndefined();
  });
});

describe("cell long press", () => {
  it("opens at the threshold without movement", () => {
    const gesture = beginLongPress(20, 30, 100);
    expect(longPressReady(gesture, 100 + LONG_PRESS_MS - 1)).toBe(false);
    expect(longPressReady(gesture, 100 + LONG_PRESS_MS)).toBe(true);
  });

  it("is cancelled by scroll-sized movement", () => {
    const gesture = beginLongPress(20, 30, 0);
    expect(moveLongPress(gesture, 24, 34)).toBe(false);
    expect(moveLongPress(gesture, 20, 42)).toBe(true);
    expect(longPressReady(gesture, LONG_PRESS_MS + 20)).toBe(false);
  });
});
