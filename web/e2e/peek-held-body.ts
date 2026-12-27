import { openGrid } from "./grid-fixture";
import { routeSizedImages } from "./peek-images";
import { expect, type Page } from "./test";

/** How many images the Item holds, its Lead Image included: enough for a
 * filmstrip. */
export const tiles = 15;

/** Keeps every Peek opened from here on awake, its bars showing. */
export function neverIdle(page: Page) {
  return page.evaluate(() => {
    const schedule = window.setTimeout;
    window.setTimeout = ((
      run: TimerHandler,
      ms?: number,
      ...rest: unknown[]
    ) => (ms === 3000 ? 0 : schedule(run, ms, ...rest))) as typeof setTimeout;
  });
}

/** Watches for the app to read the Item's body, and returns a wait for it: the
 * app holds a body only once it has read it, after the response finishes. */
export async function watchBodyRead(page: Page) {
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
  return () =>
    page.waitForFunction(
      () => (window as Window & { bodyRead?: boolean }).bodyRead,
    );
}

/** Opens the grid on an Item whose body holds enough images for a filmstrip,
 * and holds that body until `release`. The Peek never idles, which would dim
 * its controls 3s after it opens, sooner than a slowed open may land. */
export async function openHeldGrid(
  page: Page,
  {
    width = 960,
    height = 720,
    lead = [1500, 1000],
    video = false,
    count = tiles,
  }: {
    width?: number;
    height?: number;
    lead?: [number, number];
    /** A video post without a player: its photo is a poster, so its Peek shows
     * only the body's images, and opens empty without them. */
    video?: boolean;
    /** How many images the Item holds, its Lead Image included. */
    count?: number;
  } = {},
) {
  await page.setViewportSize({ width, height });
  await routeSizedImages(page);
  const { cell } = await openGrid(page, "image", false, "M", {
    lead: {
      media_url: `/media/e2e/peek/${lead[0]}x${lead[1]}.svg`,
      media_variants: [],
      media_w: lead[0],
      media_h: lead[1],
      ...(video ? { post_type: "video" } : {}),
    },
    body: Array.from(
      { length: count - 1 },
      (_, index) =>
        `<img src="/media/e2e/peek/${1600 + index}x1000.svg" width="${1600 + index}" height="1000" alt="">`,
    ).join(""),
  });
  await neverIdle(page);
  let release = () => {};
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route("**/archive/peek.html", async (route) => {
    await held;
    await route.fallback();
  });
  return {
    cell,
    release,
    openByPointer: async () => {
      await cell.hover();
      await cell.locator(".peek-pill").click();
      await expect(page.locator(".lb-overlay")).toBeVisible();
    },
    /** Lets the body go and waits for the strip it brings. */
    strip: async () => {
      await expect(page.locator(".lb-strip")).toHaveCount(0);
      release();
      await expect(page.locator(".lb-strip button")).toHaveCount(
        video ? count - 1 : count,
      );
    },
  };
}
