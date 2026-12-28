import { expect, it } from "vitest";
import { mouseMoved } from "./mouse-moved";

it("tells a move from one the browser reports for a mouse at rest", () => {
  expect(mouseMoved({ clientX: 10, clientY: 20 })).toBe(true);
  expect(mouseMoved({ clientX: 10, clientY: 20 })).toBe(false);
  expect(mouseMoved({ clientX: 10, clientY: 21 })).toBe(true);
  expect(mouseMoved({ clientX: 11, clientY: 21 })).toBe(true);
  expect(mouseMoved({ clientX: 11, clientY: 21 })).toBe(false);
});
