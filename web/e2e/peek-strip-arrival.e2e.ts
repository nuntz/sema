import {
  animationsFinished,
  animationTimeline,
  seekAnimations,
  startedAnimations,
} from "./animations";
import { openGrid } from "./grid-fixture";
import { routeSizedImages } from "./peek-images";
import { expect, type Page, test } from "./test";

// A grid Peek opens on its Lead Image while the body loads, and the body's
// images then bring a filmstrip, which leaves the image less room. The image
// goes on to its smaller place from where it is drawn (#226). Each step holds
// the timeline as the strip arrives, so it reads the first frame of whatever
// the arrival starts, and an image that snapped already sits at its new place.

const tiles = 15;

/** Opens the grid on an Item whose body holds enough images for a filmstrip,
 * and holds that body until `release`. */
async function openHeldGrid(page: Page) {
  await page.setViewportSize({ width: 960, height: 720 });
  await routeSizedImages(page);
  const { cell } = await openGrid(page, "image", false, "M", {
    lead: {
      media_url: "/media/e2e/peek/1500x1000.svg",
      media_variants: [],
      media_w: 1500,
      media_h: 1000,
    },
    body: Array.from(
      { length: tiles - 1 },
      (_, index) =>
        `<img src="/media/e2e/peek/${1600 + index}x1000.svg" width="${1600 + index}" height="1000" alt="">`,
    ).join(""),
  });
  let release = () => {};
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route("**/archive/peek.html", async (route) => {
    await held;
    await route.fallback();
  });
  return {
    openByPointer: async () => {
      await cell.hover();
      await cell.locator(".peek-pill").click();
      await expect(page.locator(".lb-overlay")).toBeVisible();
    },
    /** Lets the body go and waits for the strip it brings. */
    strip: async () => {
      await expect(page.locator(".lb-strip")).toHaveCount(0);
      release();
      await expect(page.locator(".lb-strip button")).toHaveCount(tiles);
    },
  };
}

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

test("a filmstrip that arrives once the image has grown moves it smoothly above the strip", async ({
  page,
}) => {
  const { openByPointer, strip } = await openHeldGrid(page);
  const hold = await animationTimeline(page);
  const frame = page.locator(".lb-frame");
  await openByPointer();
  await animationsFinished(frame);
  const grown = await drawn(page);

  await hold(true);
  await strip();
  await expect.poll(() => drawn(page)).toEqual(grown);
  // Partway, it is between the two sizes.
  await seekAnimations(frame, 0.3);
  const partway = await drawn(page);
  expect(partway[2]).toBeLessThan(grown[2]);
  await hold(false);
  await animationsFinished(frame);
  await expect.poll(() => restsAboveStrip(page)).toEqual(rested);
  await expect
    .poll(async () => (await drawn(page))[2])
    .toBeLessThan(partway[2]);
});

test("a filmstrip that arrives while the image grows sends it on above the strip from where it is", async ({
  page,
}) => {
  const { openByPointer, strip } = await openHeldGrid(page);
  const hold = await animationTimeline(page);
  const frame = page.locator(".lb-frame");
  await hold(true);
  await openByPointer();
  // Early in the grow, so still smaller than the place above the strip.
  await seekAnimations(frame, 0.1);
  const growing = await drawn(page);

  await strip();
  await expect.poll(() => drawn(page)).toEqual(growing);
  await seekAnimations(frame, 0.3);
  const partway = await drawn(page);
  expect(partway[2]).toBeGreaterThan(growing[2]);
  await hold(false);
  await animationsFinished(frame);
  await expect.poll(() => restsAboveStrip(page)).toEqual(rested);
  await expect
    .poll(async () => (await drawn(page))[2])
    .toBeGreaterThan(partway[2]);
});

// A key moves nothing (#88), so the refit lands in place: the timeline is
// held, and any motion would keep the image off its new place.
test("a filmstrip that arrives in a Peek a key opened refits the image in place", async ({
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

test("a filmstrip that arrives under reduced motion refits the image with no movement", async ({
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
  // Only the new Previous and Next fade in, which moves nothing.
  await expect
    .poll(() =>
      startedAnimations(page.locator(".lb-overlay"), {
        except: [".lb-nav"],
        undeclared: false,
      }),
    )
    .toEqual([]);
});

// The last input decides, not the one that opened the Peek (#88). A bare
// Shift is a key that does nothing else.
test("a key pressed while the image grows lands it above the strip at once", async ({
  page,
}) => {
  const { openByPointer, strip } = await openHeldGrid(page);
  const hold = await animationTimeline(page);
  const frame = page.locator(".lb-frame");
  await hold(true);
  await openByPointer();
  await seekAnimations(frame, 0.1);
  await page.keyboard.press("Shift");

  await strip();
  await expect.poll(() => restsAboveStrip(page)).toEqual(rested);
  await expect.poll(() => startedAnimations(frame)).toEqual([]);
});

test("a click in a Peek a key opened lets the strip move the image", async ({
  page,
}) => {
  const { strip } = await openHeldGrid(page);
  const hold = await animationTimeline(page);
  const frame = page.locator(".lb-frame");
  await page.keyboard.press("i");
  await expect(page.locator(".lb-overlay")).toBeVisible();
  await frame.click();
  await animationsFinished(frame);
  const shown = await drawn(page);

  await hold(true);
  await strip();
  await expect.poll(() => drawn(page)).toEqual(shown);
  await hold(false);
  await animationsFinished(frame);
  await expect.poll(() => restsAboveStrip(page)).toEqual(rested);
});

// The smaller fit leaves a zoomed image less room to pan, so one panned to
// its edge comes back with it.
test("a strip that arrives after a key refits a zoomed, panned image in place", async ({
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
  await page.keyboard.press("Shift");

  await hold(true);
  await strip();
  await expect.poll(() => startedAnimations(frame)).toEqual([]);
  await expect.poll(() => drawn(page)).not.toEqual(panned);
});

test("a key that pages while the image moves above the strip shows the next one in place", async ({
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
