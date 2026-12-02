import { expect, type Locator, type Page } from "@playwright/test";
import { phoneViewportMaxWidth } from "../src/viewport";

/** A phone turned on its side: a touch screen at or past the phone edge, so it
 * gets the desktop layout with touch gestures and touch sizes (#127). Use it
 * with `hasTouch: true`, which makes `(pointer: coarse)` match. */
export const landscapePhone = { width: 844, height: 390 };
if (landscapePhone.width < phoneViewportMaxWidth)
  throw new Error("landscapePhone must be at or past the phone edge");

type Point = { x: number; y: number };

/** Real touches through CDP, which the page sees as touch and pointer events
 * with `pointerType: "touch"`. Each finger is a list of points it passes
 * through, in steps; fingers move together. */
export async function touchGesture(page: Page, fingers: Point[][]) {
  const session = await page.context().newCDPSession(page);
  const at = (step: number) =>
    fingers.map((path, id) => ({
      ...path[Math.min(step, path.length - 1)],
      id,
    }));
  const steps = Math.max(...fingers.map((path) => path.length));
  await session.send("Input.dispatchTouchEvent", {
    type: "touchStart",
    touchPoints: at(0),
  });
  for (let step = 1; step < steps; step++)
    await session.send("Input.dispatchTouchEvent", {
      type: "touchMove",
      touchPoints: at(step),
    });
  await session.send("Input.dispatchTouchEvent", {
    type: "touchEnd",
    touchPoints: [],
  });
  await session.detach();
}

/** A straight path from `from` to `to` in `steps` moves. */
export function line(from: Point, to: Point, steps = 8): Point[] {
  return Array.from({ length: steps + 1 }, (_, i) => ({
    x: from.x + ((to.x - from.x) * i) / steps,
    y: from.y + ((to.y - from.y) * i) / steps,
  }));
}

/** Holds a finger on `locator` until the action sheet named for `title`
 * opens, then lifts it, and returns the sheet. */
export async function longPress(page: Page, locator: Locator, title: string) {
  const press = await locator.evaluate((element) => {
    const rect = element.getBoundingClientRect();
    return { x: rect.x + rect.width / 2, y: rect.y + rect.height - 12 };
  });
  const session = await page.context().newCDPSession(page);
  await session.send("Input.dispatchTouchEvent", {
    type: "touchStart",
    touchPoints: [press],
  });
  const sheet = page.getByRole("dialog", { name: `Actions for ${title}` });
  await expect(sheet).toBeVisible();
  await session.send("Input.dispatchTouchEvent", {
    type: "touchEnd",
    touchPoints: [],
  });
  await session.detach();
  return sheet;
}
