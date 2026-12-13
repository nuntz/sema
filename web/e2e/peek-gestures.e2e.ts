import { animationsFinished } from "./animations";
import { openGrid } from "./grid-fixture";
import { expect, type Locator, type Page, test } from "./test";
import { line, touchFrames, touchGesture } from "./touch";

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
    await page.mouse.wheel(0, -200);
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
          seen.push(await drawn(frame));
      });
      const [pinched, moved] = seen;
      expect(pinched.width / rest.width).toBeCloseTo(5, 1);
      expect(Math.abs(moved.left - pinched.left - 40)).toBeLessThanOrEqual(2);
      expect(Math.abs(moved.top - pinched.top - 30)).toBeLessThanOrEqual(2);
    });
  });
}
