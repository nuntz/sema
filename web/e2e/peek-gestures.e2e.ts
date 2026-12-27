import { animationsFinished, animationTimeline } from "./animations";
import { openGrid } from "./grid-fixture";
import { expect, type Locator, type Page, test } from "./test";
import {
  landscapePhone,
  landscapeTablet,
  line,
  touchFrames,
  touchGesture,
} from "./touch";

// Swipes, pinches, pans and double-taps in the grid's image Peek, through the
// App (#215). The fixture's Item has three 1600×1000 images.

type Point = { x: number; y: number };

async function openPeek(page: Page) {
  await openGrid(page);
  await page.keyboard.press("i");
  await expect(page.locator(".lb-counter")).toHaveText("1 / 3");
  return page.locator(".lb-frame");
}

/** The image as drawn, its transform included. */
function drawn(frame: Locator) {
  return frame.evaluate((element) => {
    const { left, top, right, bottom, width, height } =
      element.getBoundingClientRect();
    return { left, top, right, bottom, width, height };
  });
}

type Drawn = Awaited<ReturnType<typeof drawn>>;

/** The image as drawn once the page has handled the input sent so far, which
 * Chromium delivers with the next frame. */
async function drawnAfterInput(page: Page, frame: Locator) {
  await page.evaluate(
    () =>
      new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
      ),
  );
  return drawn(frame);
}

/** How far, in px, the point of the image that lay under `point` in `before`
 * now lies from it: a zoom about that point leaves it under the pointer. */
async function drift(frame: Locator, before: Drawn, point: Point) {
  const after = await drawn(frame);
  const x = after.left + ((point.x - before.left) / before.width) * after.width;
  const y = after.top + ((point.y - before.top) / before.height) * after.height;
  return Math.max(Math.abs(x - point.x), Math.abs(y - point.y));
}

/** A point 100px right of and 50px below the resting image's centre. */
function offCentre(rest: Drawn): Point {
  return {
    x: rest.left + rest.width / 2 + 100,
    y: rest.top + rest.height / 2 + 50,
  };
}

// On a desktop layout the image rests below the view's centre, between the top
// bar and the bottom edge; pan and zoom measure from there (PD2-14).
test.describe("pan and zoom measure from where the image rests", () => {
  test("a mouse at 1280: the wheel zooms about the pointer and a drag pans edge to edge", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 844 });
    const frame = await openPeek(page);
    const rest = await drawn(frame);
    const point = offCentre(rest);
    await page.mouse.move(point.x, point.y);
    // Far enough to overflow the view both ways: an image that fits it on one
    // axis stays at its rest there, whatever the pointer is over.
    await page.mouse.wheel(0, -400);
    await expect(page.locator(".lb-overlay")).toHaveAttribute("data-zoom", "");
    await animationsFinished(frame);
    await expect.poll(() => drift(frame, rest, point)).toBeLessThanOrEqual(2);

    for (const [from, to, edge] of [
      [800, 10, "bottom"],
      [10, 800, "top"],
    ] as const) {
      await page.mouse.move(640, from);
      await page.mouse.down();
      await page.mouse.move(640, to, { steps: 8 });
      await page.mouse.up();
      // Fully panned, the image's edge meets the view's: no empty band, and
      // nothing out of reach.
      await expect
        .poll(async () => {
          const box = await drawn(frame);
          return Math.round(edge === "top" ? box.top : box.bottom);
        })
        .toBe(edge === "top" ? 0 : 844);
    }
  });

  test.describe("under touch", () => {
    test.use({ viewport: { width: 1180, height: 820 }, hasTouch: true });

    test("at 1180×820 a double-tap zooms about the tap and a drag pans edge to edge", async ({
      page,
    }) => {
      const frame = await openPeek(page);
      const rest = await drawn(frame);
      const point = offCentre(rest);
      await touchGesture(page, [[point]]);
      await touchGesture(page, [[point]]);
      await expect(page.locator(".lb-overlay")).toHaveAttribute(
        "data-zoom",
        "",
      );
      await animationsFinished(frame);
      await expect.poll(() => drift(frame, rest, point)).toBeLessThanOrEqual(2);

      for (const [from, to, edge] of [
        [780, 40, "bottom"],
        [40, 780, "top"],
      ] as const) {
        await touchGesture(page, [
          line({ x: 590, y: from }, { x: 590, y: to }),
        ]);
        await expect
          .poll(async () => {
            const box = await drawn(frame);
            return Math.round(edge === "top" ? box.top : box.bottom);
          })
          .toBe(edge === "top" ? 0 : 820);
      }
    });
  });
});

// A pinch tracks the fingers' midpoint, so moving both fingers together pans
// the image with them (PD2-10).
for (const viewport of [
  { width: 390, height: 844 },
  { width: 1180, height: 820 },
]) {
  test.describe(`under touch at ${viewport.width}×${viewport.height}`, () => {
    test.use({ viewport, hasTouch: true });

    test("two fingers moving together move the image with them", async ({
      page,
    }) => {
      const frame = await openPeek(page);
      const rest = await drawn(frame);
      const middle = { x: viewport.width / 2, y: viewport.height / 2 };
      // Spread from 60px apart to 300px (5×), then move both +40/+30.
      const spread = line({ x: 0, y: 0 }, { x: 120, y: 0 });
      const together = line({ x: 0, y: 0 }, { x: 40, y: 30 }).slice(1);
      const frames = [
        ...spread.map(({ x }) => [
          { x: middle.x - 30 - x, y: middle.y },
          { x: middle.x + 30 + x, y: middle.y },
        ]),
        ...together.map(({ x, y }) => [
          { x: middle.x - 150 + x, y: middle.y + y },
          { x: middle.x + 150 + x, y: middle.y + y },
        ]),
      ];
      const seen: Drawn[] = [];
      await touchFrames(page, frames, async (step) => {
        if (step === spread.length - 1 || step === frames.length - 1)
          seen.push(await drawnAfterInput(page, frame));
      });
      const [pinched, moved] = seen;
      expect(pinched.width / rest.width).toBeCloseTo(5, 1);
      expect(Math.abs(moved.left - pinched.left - 40)).toBeLessThanOrEqual(2);
      expect(Math.abs(moved.top - pinched.top - 30)).toBeLessThanOrEqual(2);
    });
  });
}

// On its desktop layout the Peek has 112px nav zones at its sides. Under touch,
// a touch that moves on one swipes and one that doesn't pages (PD2-2).
for (const viewport of [
  landscapeTablet,
  { width: 820, height: 1180 },
  { width: 1180, height: 820 },
]) {
  test.describe(`on the nav zones under touch at ${viewport.width}×${viewport.height}`, () => {
    test.use({ viewport, hasTouch: true });

    test("a swipe from x=40 moves between images, and a tap there pages", async ({
      page,
    }) => {
      await openPeek(page);
      const counter = page.locator(".lb-counter");
      const { width, height } = viewport;
      // On each zone's Previous or Next button, then on the zone below it.
      for (const y of [height / 2, height / 2 + 100]) {
        await touchGesture(page, [
          line({ x: width - 40, y }, { x: width - 340, y }),
        ]);
        await expect(counter).toHaveText("2 / 3");
        await touchGesture(page, [line({ x: 40, y }, { x: 340, y })]);
        await expect(counter).toHaveText("1 / 3");
        await touchGesture(page, [[{ x: width - 40, y }]]);
        await expect(counter).toHaveText("2 / 3");
        await touchGesture(page, [[{ x: 40, y }]]);
        await expect(counter).toHaveText("1 / 3");
      }
    });
  });
}

// A swipe that starts while the last one settles counts (PD2-11), and a touch
// that catches the image as it moves starts from where it is (PD2-17).
for (const viewport of [
  { width: 390, height: 844 },
  landscapePhone,
  landscapeTablet,
]) {
  test.describe(`catching the image under touch at ${viewport.width}×${viewport.height}`, () => {
    test.use({ viewport, hasTouch: true });
    const middle = { x: viewport.width / 2, y: viewport.height / 2 };

    test("two swipes 100ms apart reach 3 / 3", async ({ page }) => {
      await openPeek(page);
      const swipe = () =>
        touchGesture(page, [
          line(
            { x: middle.x + 150, y: middle.y },
            { x: middle.x - 150, y: middle.y },
          ),
        ]);
      await swipe();
      await expect(page.locator(".lb-counter")).toHaveText("2 / 3");
      // biome-ignore lint/plugin: the gap between the swipes is the input, inside the first one's settle.
      await page.waitForTimeout(100);
      await swipe();
      await expect(page.locator(".lb-counter")).toHaveText("3 / 3");
    });

    test("a finger that catches the image springing back holds it there", async ({
      page,
    }) => {
      const frame = await openPeek(page);
      const rest = await drawn(frame);
      const timeline = await animationTimeline(page);
      // A slow 60px drag down springs back rather than closing the Peek.
      await touchFrames(
        page,
        line(middle, { x: middle.x, y: middle.y + 60 }).map((point) => [point]),
        async (step) => {
          if (step === 7) await timeline(true);
          // biome-ignore lint/plugin: the drag's pace is the input, slower than a flick.
          await page.waitForTimeout(30);
        },
      );
      await expect(page.locator(".lb-overlay")).toBeVisible();
      // The held spring-back sits where the finger left the image.
      const released = await drawnAfterInput(page, frame);
      expect(released.top - rest.top).toBeGreaterThan(40);
      let caught: Drawn | undefined;
      await touchFrames(page, [[middle]], async () => {
        caught = await drawnAfterInput(page, frame);
      });
      await timeline(false);
      expect(Math.abs((caught?.top ?? 0) - released.top)).toBeLessThanOrEqual(
        2,
      );
    });

    test("a second finger mid-swipe holds the image where it is", async ({
      page,
    }) => {
      const frame = await openPeek(page);
      const slide = line(
        { x: middle.x + 50, y: middle.y },
        { x: middle.x - 50, y: middle.y },
      );
      const seen: Drawn[] = [];
      await touchFrames(
        page,
        [
          ...slide.map((point) => [point]),
          [slide[slide.length - 1], { x: middle.x, y: middle.y + 80 }],
        ],
        async (step) => {
          if (step >= slide.length - 1)
            seen.push(await drawnAfterInput(page, frame));
        },
      );
      const [swiped, pinched] = seen;
      expect(Math.abs(pinched.left - swiped.left)).toBeLessThanOrEqual(2);
      await expect(page.locator(".lb-counter")).toHaveText("1 / 3");
    });
  });
}
