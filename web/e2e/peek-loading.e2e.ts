import { openGrid } from "./grid-fixture";
import { expect, type Page, test } from "./test";
import { line, touchGesture } from "./touch";

// What the grid's image Peek shows and fetches while its images load, through
// the App with routed images (#216).

// Two flat colours, so a pixel says which image the frame shows.
const first = "/media/e2e-peek/first.svg";
const second = "/media/e2e-peek/second.svg";
const flat = (fill: string) =>
  `<svg xmlns="http://www.w3.org/2000/svg" width="1600" height="1000"><rect width="1600" height="1000" fill="${fill}"/></svg>`;

/** Serves the two images, holding the second for `ms`, and opens the Peek on
 * the first. */
async function openSlowPeek(page: Page, ms: number) {
  await page.route("**/media/e2e-peek/*.svg", async (route) => {
    const slow = route.request().url().endsWith(second);
    if (slow) await new Promise((resolve) => setTimeout(resolve, ms));
    await route
      .fulfill({
        contentType: "image/svg+xml",
        body: flat(slow ? "#20a040" : "#d02020"),
      })
      .catch(() => {});
  });
  await openGrid(page, "image", false, "M", {
    lead: { media_url: first },
    body: `<p>Article body</p><img src="${second}" width="1600" height="1000" alt="Second"><img src="/media/e2e/lightbox-images/3.svg" width="1600" height="1000" alt="Third">`,
  });
  await page.keyboard.press("i");
  await expect(page.locator(".lb-counter")).toHaveText("1 / 3");
  await expect.poll(() => shown(page)).toBe("first");
}

/** Which image is drawn at the centre of where the frame rests, a settling
 * swipe's neighbour included. */
async function shown(page: Page) {
  const box = await page.locator(".lb-frame").evaluate((frame) => {
    const element = frame as HTMLElement;
    return {
      x: element.offsetLeft,
      y: element.offsetTop,
      width: element.offsetWidth,
      height: element.offsetHeight,
    };
  });
  const png = await page.screenshot({
    clip: {
      x: Math.round(box.x + box.width / 2),
      y: Math.round(box.y + box.height / 2),
      width: 1,
      height: 1,
    },
  });
  const [r, g] = await page.evaluate(async (data) => {
    const bytes = Uint8Array.from(atob(data), (c) => c.charCodeAt(0));
    const bitmap = await createImageBitmap(new Blob([bytes]));
    const canvas = new OffscreenCanvas(1, 1);
    const context = canvas.getContext("2d");
    context?.drawImage(bitmap, 0, 0);
    return Array.from(context?.getImageData(0, 0, 1, 1).data ?? []);
  }, png.toString("base64"));
  return r > 150 && g < 80 ? "first" : g > 120 && r < 80 ? "second" : "other";
}

/** Polls, through the second image's load, that the frame never draws the
 * first image and shows the Peek's loading state, then the second image. */
async function expectNoPreviousImage(page: Page) {
  let done = false;
  void page
    .waitForResponse((response) => response.url().endsWith(second))
    .then(() => {
      done = true;
    });
  let polls = 0;
  while (!done) {
    expect(await shown(page)).not.toBe("first");
    if (done) break;
    await expect(page.locator(".lb-frame .lb-progress")).toBeVisible();
    polls++;
  }
  expect(polls).toBeGreaterThan(3);
  await expect.poll(() => shown(page)).toBe("second");
  await expect(page.locator(".lb-frame .lb-progress")).toHaveCount(0);
}

// Moving to an image that hasn't loaded shows the loading state under the new
// counter, never the previous image (PD2-4).
test.describe("an image still loading", () => {
  test("at 1280 by key: no previous image shows during the load", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 844 });
    await openSlowPeek(page, 2000);
    await page.keyboard.press("ArrowRight");
    await expect(page.locator(".lb-counter")).toHaveText("2 / 3");
    await expectNoPreviousImage(page);
  });

  test.describe("under touch at 390", () => {
    test.use({ viewport: { width: 390, height: 844 }, hasTouch: true });

    test("by swipe: no previous image shows during the load", async ({
      page,
    }) => {
      await openSlowPeek(page, 2000);
      await touchGesture(page, [line({ x: 345, y: 422 }, { x: 45, y: 422 })]);
      await expect(page.locator(".lb-counter")).toHaveText("2 / 3");
      await expectNoPreviousImage(page);
    });
  });
});

// A big set loads what's in view first: the current image and one neighbour
// on each side, and the filmstrip tiles in view; the Lead's tile is its
// smallest variant (PD2-8).
for (const viewport of [
  { width: 1280, height: 844 },
  { width: 390, height: 844 },
]) {
  test(`at ${viewport.width} a 61-image Peek fetches three frame images and the tiles in view`, async ({
    page,
  }) => {
    await page.setViewportSize(viewport);
    const requested = new Set<string>();
    let counting = false;
    await page.route("**/media/e2e-many/*.svg", async (route) => {
      const path = new URL(route.request().url()).pathname;
      if (counting) requested.add(path);
      await route.fulfill({
        contentType: "image/svg+xml",
        body: flat("#406080"),
      });
    });
    const variant = (width: number) => ({
      url: `/media/e2e-many/lead-${width}.svg`,
      width,
      height: (width * 5) / 8,
    });
    const { cell } = await openGrid(page, "image", false, "M", {
      lead: {
        media_url: "/media/e2e-many/lead-1600.svg",
        media_variants: [variant(160), variant(640), variant(1600)],
      },
      body: Array.from(
        { length: 60 },
        (_, i) =>
          `<img src="/media/e2e-many/${i + 1}.svg" width="1600" height="1000" alt="">`,
      ).join(""),
    });
    await expect
      .poll(() =>
        cell
          .locator("img")
          .first()
          .evaluate((image) => (image as HTMLImageElement).complete),
      )
      .toBe(true);
    counting = true;
    await page.keyboard.press("i");
    await expect(page.locator(".lb-counter")).toHaveText("1 / 61");
    const tiles = page.locator(".lb-strip img");
    await expect(tiles.first()).toHaveJSProperty("complete", true);
    expect(
      new URL(
        await tiles
          .first()
          .evaluate((image) => (image as HTMLImageElement).currentSrc),
      ).pathname,
    ).toBe("/media/e2e-many/lead-160.svg");
    // The tiles in view, inside the strip's visible box.
    const inView = await page.locator(".lb-strip").evaluate((strip) => {
      const box = strip.getBoundingClientRect();
      return Array.from(strip.querySelectorAll("img")).filter((image) => {
        const tile = image.getBoundingClientRect();
        return (
          tile.right > Math.max(0, box.left) &&
          tile.left < Math.min(innerWidth, box.right)
        );
      }).length;
    });
    expect(inView).toBeGreaterThan(4);
    expect(inView).toBeLessThan(40);
    // biome-ignore lint/plugin: requests that should never come have no event to wait for.
    await page.waitForTimeout(1000);
    expect(requested.size).toBeLessThanOrEqual(3 + inView);
  });
}
