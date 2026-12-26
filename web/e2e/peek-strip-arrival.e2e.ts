import {
  animationsFinished,
  animationTimeline,
  seekAnimations,
  startedAnimations,
} from "./animations";
import { openHeldGrid, tiles } from "./peek-held-body";
import { expect, type Page, test } from "./test";

// A grid Peek opens on its Lead Image while the body loads, and the body's
// images then bring a filmstrip, into the room the Peek kept for it: the image
// stays as it is (#226, peek-open.e2e.ts). Each step holds the timeline as the
// strip arrives, so it reads the first frame of whatever the arrival starts.

/** Where the image is drawn, mid-animation included: left, top, width and
 * height, to the pixel. */
const drawn = (page: Page) =>
  page.locator(".lb-frame").evaluate((frame) => {
    const { left, top, width, height } = frame.getBoundingClientRect();
    return [left, top, width, height].map(Math.round);
  });

/** Whether the image has the room the strip leaves: below the top bar, above
 * the strip, and filling what is between, 20px clear of each. */
const restsAboveStrip = (page: Page) =>
  page.evaluate(() => {
    const box = (selector: string) =>
      document.querySelector(selector)?.getBoundingClientRect();
    const [top, frame, strip] = [".lb-top", ".lb-frame", ".lb-strip"].map(box);
    if (!top || !frame || !strip) return "missing the bar, image or strip";
    return [frame.top - top.bottom, strip.top - frame.bottom].map(Math.round);
  });
const rested = [20, 20];

test("a filmstrip that arrives in a Peek a key opened shows in place, under the image", async ({
  page,
}) => {
  const { strip } = await openHeldGrid(page);
  const hold = await animationTimeline(page);
  const overlay = page.locator(".lb-overlay");
  await hold(true);
  await page.keyboard.press("i");
  await expect(overlay).toBeVisible();

  await strip();
  await expect.poll(() => restsAboveStrip(page)).toEqual(rested);
  await expect.poll(() => startedAnimations(overlay)).toEqual([]);
});

test("a filmstrip that arrives under reduced motion shows at once", async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  const { openByPointer, strip } = await openHeldGrid(page);
  const hold = await animationTimeline(page);
  await openByPointer();
  await animationsFinished(page.locator(".lb-frame"));

  await hold(true);
  await strip();
  await expect.poll(() => restsAboveStrip(page)).toEqual(rested);
  // What the set brings shows at once too.
  await expect
    .poll(() =>
      startedAnimations(page.locator(".lb-overlay"), { undeclared: false }),
    )
    .toEqual([]);
});

test("a filmstrip that arrives leaves a zoomed, panned image where it is", async ({
  page,
}) => {
  const { openByPointer, strip } = await openHeldGrid(page);
  const hold = await animationTimeline(page);
  const frame = page.locator(".lb-frame");
  await openByPointer();
  await animationsFinished(frame);
  await page.mouse.move(480, 390);
  await page.mouse.wheel(0, -1000);
  await expect(page.locator(".lb-overlay")).toHaveAttribute("data-zoom", "");
  await page.mouse.down();
  await page.mouse.move(10, 10, { steps: 8 });
  await page.mouse.up();
  await animationsFinished(frame);
  const panned = await drawn(page);

  await hold(true);
  await strip();
  await expect.poll(() => startedAnimations(frame)).toEqual([]);
  expect(await drawn(page)).toEqual(panned);
});

test("a key that pages as the strip arrives shows the next one in place", async ({
  page,
}) => {
  const { openByPointer, strip } = await openHeldGrid(page);
  const hold = await animationTimeline(page);
  await openByPointer();
  await animationsFinished(page.locator(".lb-frame"));

  await hold(true);
  await strip();
  await page.keyboard.press("ArrowRight");
  await expect(page.locator(".lb-counter")).toHaveText(`2 / ${tiles}`);
  await expect.poll(() => restsAboveStrip(page)).toEqual(rested);
  await expect
    .poll(() => startedAnimations(page.locator(".lb-frame")))
    .toEqual([]);
});

test("a filmstrip that arrives as the Peek flies back leaves the image on its way", async ({
  page,
}) => {
  const { openByPointer, strip } = await openHeldGrid(page);
  const hold = await animationTimeline(page);
  const frame = page.locator(".lb-frame");
  await openByPointer();
  await animationsFinished(frame);

  await hold(true);
  await page.getByRole("button", { name: "Close Peek", exact: true }).click();
  await expect(page.locator(".lb-overlay")).toHaveAttribute("data-closing", "");
  await seekAnimations(frame, 0.2);
  const leaving = await drawn(page);
  await strip();
  await expect.poll(() => drawn(page)).toEqual(leaving);
  await hold(false);
  await expect(page.locator(".lb-overlay")).toHaveCount(0);
});
