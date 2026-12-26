import {
  advanceAnimations,
  animationsFinished,
  animationTimeline,
  seekAnimations,
  startedAnimations,
} from "./animations";
import { offOrigin } from "./peek-frame";
import { openHeldGrid, tiles } from "./peek-held-body";
import { expect, type Page, test } from "./test";
import { touchFrames } from "./touch";

// A grid Peek on an Item with many images opens as one movement: the image
// flies from its cell to where it rests, and what its set brings, the
// counter, Previous and Next and the filmstrip, comes in together as it
// lands. Each step holds the timeline and seeks through it, so it reads the
// frames a slow device would draw.

const cellImage = '[data-item-id="peek"] img';

/** What one frame of the open shows: the image's drawn and laid-out widths,
 * how far it reaches past the strip's top, and how opaque each part is drawn,
 * its parents' opacity included: the counter sits in the top bar. */
const shown = (page: Page) =>
  page.evaluate(() => {
    const opacity = (selector: string) => {
      let element = document.querySelector(selector);
      if (!element) return undefined;
      let drawn = 1;
      for (; element; element = element.parentElement)
        drawn *= Number(getComputedStyle(element).opacity);
      return drawn;
    };
    const frame = document.querySelector<HTMLElement>(".lb-frame");
    const strip = document.querySelector(".lb-strip");
    const box = frame?.getBoundingClientRect();
    return {
      width: box?.width ?? 0,
      ratio: box ? box.width / box.height : 0,
      restWidth: frame?.offsetWidth ?? 0,
      overlap:
        box && strip ? box.bottom - strip.getBoundingClientRect().top : 0,
      scrim: opacity(".lb-scrim"),
      top: opacity(".lb-top"),
      counter: opacity(".lb-counter"),
      previous: opacity(".lb-zone-prev .lb-nav"),
      next: opacity(".lb-zone-next .lb-nav"),
      strip: opacity(".lb-strip"),
    };
  });

/** Seeks everything the Peek is animating through its length, and reads each
 * step. */
async function through(page: Page) {
  const overlay = page.locator(".lb-overlay");
  const frames = [];
  for (const at of [0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 0.9, 0.99]) {
    await seekAnimations(overlay, at);
    frames.push({ at, ...(await shown(page)) });
  }
  return frames;
}

/** Plays the Peek on past the end of what it is animating, and reads each
 * step: what started at different moments keeps its distance. */
async function onward(page: Page) {
  const overlay = page.locator(".lb-overlay");
  const frames = [];
  for (let at = 15; at <= 195; at += 15) {
    await advanceAnimations(overlay, 15);
    frames.push({ at, ...(await shown(page)) });
  }
  return frames;
}

/** The steps at which the strip shows over the image. */
const crossings = (frames: Awaited<ReturnType<typeof through>>) =>
  frames.filter(({ strip = 0, overlap }) => strip > 0.01 && overlap > 0.5);

/** Opens the Peek with its body already fetched, as the pill was hovered
 * before it was clicked, with the timeline held at its first frame. */
async function openKnown(page: Page, held: ReturnType<typeof openHeldGrid>) {
  const { cell, release } = await held;
  const hold = await animationTimeline(page);
  // The app holds the body once it has read it, after the response finishes.
  await page.evaluate(() => {
    const record = window as Window & { bodyRead?: boolean };
    const text = Response.prototype.text;
    Response.prototype.text = async function () {
      const markup = await text.call(this);
      if (this.url.endsWith("/archive/peek.html"))
        setTimeout(() => {
          record.bodyRead = true;
        });
      return markup;
    };
  });
  release();
  await cell.hover();
  await cell.locator(".peek-pill").hover();
  await page.waitForFunction(
    () => (window as Window & { bodyRead?: boolean }).bodyRead,
  );
  await hold(true);
  await cell.locator(".peek-pill").click();
  await expect(page.locator(".lb-strip button")).toHaveCount(tiles);
  return hold;
}

test("an Item's images fetched as the pill is hovered open the Peek on its whole set", async ({
  page,
}) => {
  const requests: string[] = [];
  page.on("request", (request) => {
    if (request.url().endsWith("/archive/peek.html"))
      requests.push(request.url());
  });
  const held = openHeldGrid(page);
  await held;
  // How many tiles the strip has as the Peek mounts, before anything paints.
  await page.evaluate(() => {
    const record = window as Window & { tilesAtOpen?: number };
    new MutationObserver((_, observer) => {
      if (!document.querySelector(".lb-overlay")) return;
      observer.disconnect();
      record.tilesAtOpen = document.querySelectorAll(".lb-strip button").length;
    }).observe(document.body, { childList: true, subtree: true });
  });
  const hold = await openKnown(page, held);
  await expect
    .poll(() =>
      page.evaluate(
        () => (window as Window & { tilesAtOpen?: number }).tilesAtOpen,
      ),
    )
    .toBe(tiles);

  // One flight, to where the image rests: its laid-out place never changes,
  // and it only ever grows.
  const frames = await through(page);
  expect(new Set(frames.map(({ restWidth }) => restWidth)).size).toBe(1);
  expect(
    frames.filter(({ width }, i) => i && width < frames[i - 1].width),
  ).toEqual([]);
  expect(crossings(frames)).toEqual([]);
  await hold(false);
  await animationsFinished(page.locator(".lb-overlay"), { subtree: true });
  await expect
    .poll(async () => {
      const { width, restWidth, strip, counter } = await shown(page);
      return { width: Math.round(width), strip, counter, restWidth };
    })
    .toEqual({
      width: frames[0].restWidth,
      strip: 1,
      counter: 1,
      restWidth: frames[0].restWidth,
    });
  expect(requests).toHaveLength(1);
});

test.describe("on a touch screen", () => {
  test.use({ hasTouch: true });

  test("a finger on the pill fetches the Item's images before it lifts", async ({
    page,
  }) => {
    const { cell, strip } = await openHeldGrid(page);
    const pill = await cell.locator(".peek-pill").evaluate((element) => {
      const { left, top, width, height } = element.getBoundingClientRect();
      return { x: left + width / 2, y: top + height / 2 };
    });
    const requested = page.waitForRequest("**/archive/peek.html");
    await touchFrames(page, [[pill]], async () => {
      await requested;
      await expect(page.locator(".lb-overlay")).toHaveCount(0);
    });
    await expect(page.locator(".lb-overlay")).toBeVisible();
    await strip();
  });
});

test("a body that failed as the pill was hovered is fetched again on opening", async ({
  page,
}) => {
  const { cell, release } = await openHeldGrid(page);
  release();
  let failed = false;
  await page.route("**/archive/peek.html", async (route) => {
    if (failed) return route.fallback();
    failed = true;
    await route.fulfill({ status: 500 });
  });
  const response = page.waitForResponse("**/archive/peek.html");
  await cell.hover();
  await cell.locator(".peek-pill").hover();
  expect((await response).status()).toBe(500);
  await cell.locator(".peek-pill").click();
  await expect(page.locator(".lb-strip button")).toHaveCount(tiles);
});

// What the body brings can't be known before it loads, so a Peek that opens
// without it leaves a filmstrip its room from the first frame: once it shows,
// its image never changes size or place, whenever the set arrives.
for (const [set, count] of [
  ["a filmstrip", tiles],
  ["too few images for a filmstrip", 5],
] as const)
  for (const when of ["as the image grows", "once it has landed"])
    test(`an image keeps its size when ${set} arrives ${when}`, async ({
      page,
    }) => {
      const { openByPointer, release } = await openHeldGrid(page, { count });
      const hold = await animationTimeline(page);
      const overlay = page.locator(".lb-overlay");
      const rest = () =>
        page.locator(".lb-frame").evaluate((element) => {
          const { offsetLeft, offsetTop, offsetWidth, offsetHeight } =
            element as HTMLElement;
          return [offsetLeft, offsetTop, offsetWidth, offsetHeight];
        });
      await hold(true);
      await openByPointer();
      if (when === "as the image grows") await seekAnimations(overlay, 0.4);
      else {
        await hold(false);
        await animationsFinished(overlay, { subtree: true });
        await hold(true);
      }
      const before = { rest: await rest(), width: (await shown(page)).width };
      release();
      await expect(page.locator(".lb-counter")).toHaveText(`1 / ${count}`);
      // The refit, if any, follows the set by a frame.
      await page.evaluate(
        () =>
          new Promise((resolve) =>
            requestAnimationFrame(() => requestAnimationFrame(resolve)),
          ),
      );
      expect({ rest: await rest(), width: (await shown(page)).width }).toEqual(
        before,
      );
      await hold(false);
      await animationsFinished(overlay, { subtree: true });
      expect(await rest()).toEqual(before.rest);
    });

// With no Lead Image the Peek opens on an empty frame, which has its first
// image's shape to take once the set arrives.
test("a first image that arrives mid-flight bends the flight without reversing it at once", async ({
  page,
}) => {
  const { openByPointer, strip } = await openHeldGrid(page, { video: true });
  const hold = await animationTimeline(page);
  const frame = page.locator(".lb-frame");
  await hold(true);
  await openByPointer();
  // Already wider than the image's own place, and still growing.
  await seekAnimations(frame, 0.4);
  const arrival = await shown(page);
  await strip();
  await expect
    .poll(async () => Math.round((await shown(page)).width))
    .toBe(Math.round(arrival.width));
  expect((await shown(page)).restWidth).toBeLessThan(arrival.width);
  await seekAnimations(frame, 0.02);
  expect((await shown(page)).width).toBeGreaterThan(arrival.width + 1);
  await seekAnimations(frame, 0.99);
  const { width, restWidth } = await shown(page);
  expect(Math.abs(width - restWidth)).toBeLessThan(2);
});

for (const when of ["mid-flight", "after it lands"])
  test(`a set that arrives ${when} comes in together, clear of the image`, async ({
    page,
  }) => {
    const { openByPointer, strip } = await openHeldGrid(page);
    const hold = await animationTimeline(page);
    const overlay = page.locator(".lb-overlay");
    await hold(true);
    await openByPointer();
    if (when === "mid-flight") await seekAnimations(overlay, 0.4);
    else {
      await hold(false);
      await animationsFinished(overlay, { subtree: true });
      await hold(true);
    }
    await strip();
    await expect
      .poll(async () => {
        const { counter, next, strip } = await shown(page);
        return [counter, next, strip];
      })
      .toEqual([0, 0, 0]);
    const frames = await onward(page);
    for (const { at, counter, next, strip } of frames)
      expect([at, counter, next]).toEqual([at, strip, strip]);
    expect(crossings(frames)).toEqual([]);
    await hold(false);
    await animationsFinished(overlay, { subtree: true });
    await expect.poll(async () => (await shown(page)).strip).toBe(1);
  });

// On a phone the strip lies over the view, so the image's flight goes on
// unchanged, and what the set brings lands with it rather than a whole
// entrance later.
test("a set that arrives mid-flight on a phone lands with the image", async ({
  page,
}) => {
  const { openByPointer, strip } = await openHeldGrid(page, {
    width: 390,
    height: 844,
  });
  const hold = await animationTimeline(page);
  const overlay = page.locator(".lb-overlay");
  await hold(true);
  await openByPointer();
  await advanceAnimations(overlay, 70);
  await strip();
  await expect.poll(async () => (await shown(page)).strip).toBe(0);
  // 100ms on the flight is 10ms short of its end, and the strip nearly in.
  await advanceAnimations(overlay, 100);
  const { strip: opacity, counter, top } = await shown(page);
  expect(top).toBeGreaterThan(0.7);
  expect([opacity, counter]).toEqual([top, top]);
});

// Arriving as the image lands, the strip still fades in from nothing.
test("a set that arrives late in the flight on a phone fades in whole", async ({
  page,
}) => {
  const { openByPointer, strip } = await openHeldGrid(page, {
    width: 390,
    height: 844,
  });
  const hold = await animationTimeline(page);
  const overlay = page.locator(".lb-overlay");
  await hold(true);
  await openByPointer();
  await advanceAnimations(overlay, 170);
  await strip();
  await expect.poll(async () => (await shown(page)).strip).toBeLessThan(0.05);
  await advanceAnimations(overlay, 30);
  const { strip: opacity } = await shown(page);
  expect(opacity).toBeGreaterThan(0.4);
  expect(opacity).toBeLessThan(0.6);
});

test("Previous, disabled on the first image, never shows brighter than it rests", async ({
  page,
}) => {
  const hold = await openKnown(page, openHeldGrid(page));
  const frames = await through(page);
  await hold(false);
  await animationsFinished(page.locator(".lb-overlay"), { subtree: true });
  const { previous = 0 } = await shown(page);
  expect(previous).toBeLessThan(1);
  expect(frames.filter((frame) => (frame.previous ?? 0) > previous)).toEqual(
    [],
  );
});

test("the scrim darkens as fast as the image grows", async ({ page }) => {
  const { openByPointer } = await openHeldGrid(page);
  const hold = await animationTimeline(page);
  await hold(true);
  await openByPointer();
  const start = (await shown(page)).width;
  for (const { width, restWidth, scrim = 0 } of await through(page)) {
    const grown = (width - start) / (restWidth - start);
    expect(Math.abs(scrim - grown)).toBeLessThan(0.02);
  }
});

// The last input decides (#88), for what the set brings as for the image.
test("a set that arrives after a key comes in at once, in a Peek a pointer opened", async ({
  page,
}) => {
  const { openByPointer, strip } = await openHeldGrid(page);
  const hold = await animationTimeline(page);
  const overlay = page.locator(".lb-overlay");
  await openByPointer();
  await animationsFinished(overlay, { subtree: true });
  await page.keyboard.press("Shift");
  await hold(true);
  await strip();
  await expect.poll(() => startedAnimations(overlay)).toEqual([]);
  const { strip: opacity, counter, next } = await shown(page);
  expect([opacity, counter, next]).toEqual([1, 1, 1]);
});

// Each part decides as it mounts: a click after a key once restarted the
// entrance of Previous and Next, and they blinked out.
test("a click after a key pages with Previous and Next in place", async ({
  page,
}) => {
  const { release } = await openHeldGrid(page);
  release();
  await page.keyboard.press("i");
  await expect(page.locator(".lb-strip button")).toHaveCount(tiles);
  const hold = await animationTimeline(page);
  await hold(true);
  await page.getByRole("button", { name: "Next image", exact: true }).click();
  await expect(page.locator(".lb-counter")).toHaveText(/^2 /);
  await expect
    .poll(() =>
      startedAnimations(page.locator(".lb-nav").last(), {
        // Focus shows the button's Tooltip, as on every control.
        except: [".tooltip-bubble"],
      }),
    )
    .toEqual([]);
  expect((await shown(page)).next).toBe(1);
});

test("a zoom while the flight bends is followed, not jumped to at the end", async ({
  page,
}) => {
  const { openByPointer, strip } = await openHeldGrid(page, { video: true });
  const hold = await animationTimeline(page);
  const overlay = page.locator(".lb-overlay");
  await hold(true);
  await openByPointer();
  await advanceAnimations(overlay, 70);
  await strip();
  // It zooms once it has loaded.
  await expect(page.locator(".lb-image")).toHaveAttribute("data-decoded", "");
  await page.locator(".lb-frame").hover();
  await page.mouse.wheel(0, -400);
  await expect
    .poll(() =>
      page
        .locator(".lb-frame")
        .evaluate((frame) => /scale\((?!1\))/.test(frame.style.transform)),
    )
    .toBe(true);
  // 165ms of the bend's 180ms: the zoom is nearly all there.
  await advanceAnimations(overlay, 165);
  const { width } = await shown(page);
  await advanceAnimations(overlay, 1000);
  const landed = (await shown(page)).width;
  expect(landed).toBeGreaterThan((await shown(page)).restWidth * 1.1);
  expect(width / landed).toBeGreaterThan(0.97);
});

test("a close while the Peek opens takes everything from where it is", async ({
  page,
}) => {
  const hold = await openKnown(page, openHeldGrid(page));
  const overlay = page.locator(".lb-overlay");
  await seekAnimations(overlay, 0.85);
  const opening = await shown(page);
  expect(opening.strip).toBeGreaterThan(0.3);

  await page.getByRole("button", { name: "Close Peek", exact: true }).click();
  await expect(overlay).toHaveAttribute("data-closing", "");
  // The first frame is the one it interrupted, and each part only leaves.
  const { overlap: _, ...parts } = opening;
  await expect
    .poll(() => shown(page))
    .toMatchObject(
      Object.fromEntries(
        Object.entries(parts).map(([part, value]) => [
          part,
          expect.closeTo(value ?? 0, 2),
        ]),
      ),
    );
  const frames = [opening, ...(await through(page))];
  const rising = (
    ["width", "scrim", "top", "counter", "next", "strip"] as const
  ).flatMap((part) =>
    frames.flatMap((frame, i) =>
      i && (frame[part] ?? 0) > (frames[i - 1][part] ?? 0) + 0.01
        ? [`${part} rises at step ${i}`]
        : [],
    ),
  );
  expect(rising).toEqual([]);
  await hold(false);
  await expect(overlay).toHaveCount(0);
});

// A phone's cell shows a wide crop of a tall photo: the largest difference
// between the two.
test("the image grows from its cell's crop and returns to it, never squashed", async ({
  page,
}) => {
  const { openByPointer } = await openHeldGrid(page, {
    width: 390,
    height: 844,
    lead: [1000, 1500],
  });
  const hold = await animationTimeline(page);
  const frame = page.locator(".lb-frame");
  const squashed = (frames: Awaited<ReturnType<typeof through>>) =>
    frames.filter(({ ratio }) => Math.abs(ratio - 1000 / 1500) > 0.01);
  await hold(true);
  await openByPointer();
  await expect.poll(() => offOrigin(page, cellImage)).toEqual([0, 0, 0, 0]);
  expect(squashed(await through(page))).toEqual([]);
  await hold(false);
  await animationsFinished(frame);

  await hold(true);
  await page.getByRole("button", { name: "Close Peek", exact: true }).click();
  await expect(page.locator(".lb-overlay")).toHaveAttribute("data-closing", "");
  expect(squashed(await through(page))).toEqual([]);
  await seekAnimations(frame, 0.9999);
  await expect.poll(() => offOrigin(page, cellImage)).toEqual([0, 0, 0, 0]);
  await hold(false);
  await expect(page.locator(".lb-overlay")).toHaveCount(0);
});

// Its set holds only body images, which the page never drew.
test("a Peek with no Lead Image grows from its cell, its images fetched or not", async ({
  page,
}) => {
  const { openByPointer, release } = await openHeldGrid(page, { video: true });
  const hold = await animationTimeline(page);
  const overlay = page.locator(".lb-overlay");
  const tile = page.locator(".lb-strip button");
  await hold(true);
  await openByPointer();
  const start = (await shown(page)).width;
  await advanceAnimations(overlay, 40);
  const before = (await shown(page)).width;
  expect(before).toBeGreaterThan(start);
  // The set landing mid-flight bends the flight to its first image's place.
  release();
  await expect(tile).toHaveCount(tiles - 1);
  await expect
    .poll(async () => Math.abs((await shown(page)).width - before))
    .toBeLessThan(2);
  await hold(false);
  await animationsFinished(overlay, { subtree: true });
  await page.getByRole("button", { name: "Close Peek", exact: true }).click();
  await expect(overlay).toHaveCount(0);

  // Already in, the set opens the Peek, from the cell all the same.
  await hold(true);
  await openByPointer();
  await expect(tile).toHaveCount(tiles - 1);
  const again = await shown(page);
  expect(again.width).toBeLessThan(again.restWidth * 0.6);
});
