import {
  type CDPSession,
  expect,
  type Locator,
  type Page,
} from "@playwright/test";
import { phoneViewportMaxWidth, shortPeekMaxHeight } from "../src/viewport";

/** A phone turned on its side: a touch screen at or past the phone edge, so it
 * gets the desktop layout with touch gestures and touch sizes (#127), except in
 * the image Peek, which takes its phone layout on so short a screen (#223). Use
 * it with `hasTouch: true`, which makes `(pointer: coarse)` match. */
export const landscapePhone = { width: 844, height: 390 };
if (
  landscapePhone.width < phoneViewportMaxWidth ||
  landscapePhone.height >= shortPeekMaxHeight
)
  throw new Error("landscapePhone must be past the phone edge, and short");

/** A small tablet on its side: a touch screen that gets the desktop layout in
 * the image Peek too, nav zones included, though not by much. */
export const landscapeTablet = { width: 1024, height: 600 };
if (
  landscapeTablet.width < phoneViewportMaxWidth ||
  landscapeTablet.height < shortPeekMaxHeight
)
  throw new Error("landscapeTablet must be past both of the Peek's edges");

type Point = { x: number; y: number };

const sessions = new WeakMap<Page, Promise<CDPSession>>();

/** One CDP session per page for every touch, left attached: detaching any
 * session lets a held animation timeline (`animationTimeline`) run again, so
 * a touch that detached its own would let the motion it started finish before
 * a check could list it (#206). */
function touchSession(page: Page) {
  let session = sessions.get(page);
  if (!session) {
    session = page.context().newCDPSession(page);
    sessions.set(page, session);
  }
  return session;
}

/** Real touches through CDP, which the page sees as touch and pointer events
 * with `pointerType: "touch"`. Each finger is a list of points it passes
 * through, in steps; fingers move together. */
export async function touchGesture(page: Page, fingers: Point[][]) {
  const steps = Math.max(...fingers.map((path) => path.length));
  await touchFrames(
    page,
    Array.from({ length: steps }, (_, step) =>
      fingers.map((path) => path[Math.min(step, path.length - 1)]),
    ),
  );
}

/** Real touches through CDP, one frame per step: each frame lists the fingers
 * down at that step, finger `i` at index `i`, so a finger added to a later
 * frame lands mid-gesture. `afterFrame` runs after each frame lands, to move
 * the page's clock or check the page mid-gesture; then every finger lifts. */
export async function touchFrames(
  page: Page,
  frames: Point[][],
  afterFrame?: (step: number) => Promise<void>,
) {
  const session = await touchSession(page);
  for (const [step, frame] of frames.entries()) {
    await session.send("Input.dispatchTouchEvent", {
      type: step === 0 ? "touchStart" : "touchMove",
      touchPoints: frame.map((point, id) => ({ ...point, id })),
    });
    await afterFrame?.(step);
  }
  await session.send("Input.dispatchTouchEvent", {
    type: "touchEnd",
    touchPoints: [],
  });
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
  const session = await touchSession(page);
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
  return sheet;
}
