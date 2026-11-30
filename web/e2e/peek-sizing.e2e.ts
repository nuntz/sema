import { animationsFinished } from "./animations";
import { openGrid } from "./grid-fixture";
import { activateStandalone, simulateStatusBar } from "./standalone";
import { expect, type Page, test } from "./test";

// A Peek's image shows at a size that suits it, between its bars, and every
// caption can be read in full (#130). Each opens from the grid through the
// App, on routed images whose stored size the step names.

const svg = (width: number, height: number) =>
  `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}"><path fill="#52697c" d="M0 0h${width}v${height}H0z"/></svg>`;

/** Serves `/media/e2e/peek/<w>x<h>.svg` at that size. */
async function routeSizedImages(page: Page) {
  await page.route("**/media/e2e/peek/*.svg", (route) => {
    const [, width, height] =
      /(\d+)x(\d+)\.svg/.exec(route.request().url()) ?? [];
    return route.fulfill({
      contentType: "image/svg+xml",
      body: svg(Number(width), Number(height)),
    });
  });
}

/** Opens the Peek on a lead of the given stored size, over a body of `body`. */
async function peekLead(
  page: Page,
  width: number,
  height: number,
  body = "<p>Only text</p>",
) {
  await routeSizedImages(page);
  await openGrid(page, "image", false, "M", {
    lead: {
      media_url: `/media/e2e/peek/${width}x${height}.svg`,
      media_variants: [],
      media_w: width,
      media_h: height,
    },
    body,
  });
  await page.keyboard.press("i");
  await expect(page.locator(".lb-overlay")).toBeVisible();
  await expect
    .poll(() =>
      page
        .locator(".lb-image")
        .first()
        .evaluate((image) => (image as HTMLImageElement).naturalWidth),
    )
    .toBe(width);
}

const box = (page: Page, selector: string) =>
  page
    .locator(selector)
    .first()
    .evaluate((element) => {
      const { left, top, right, bottom, width, height } =
        element.getBoundingClientRect();
      return { left, top, right, bottom, width, height };
    });

for (const width of [390, 1280])
  test(`a small Lead Image shows at its natural size, centred, at ${width}px`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 900 });
    await peekLead(page, 40, 40);
    await expect
      .poll(async () => {
        const frame = await box(page, ".lb-frame");
        return [frame.width, frame.height, frame.left + frame.width / 2];
      })
      .toEqual([40, 40, width / 2]);
  });

test("at 1280px the image fits between the top bar and the filmstrip, whose tiles are 44px square", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  const images = Array.from(
    { length: 40 },
    (_, index) =>
      `<img src="/media/e2e/lightbox-images/1.svg?image=${index}" width="1600" height="1000" alt="">`,
  ).join("");
  await openGrid(page, "image", false, "M", { body: images });
  await page.keyboard.press("i");
  await expect(page.locator(".lb-strip button")).toHaveCount(41);
  await expect
    .poll(async () => {
      const [top, frame, strip] = await Promise.all([
        box(page, ".lb-top"),
        box(page, ".lb-frame"),
        box(page, ".lb-strip"),
      ]);
      return {
        clearsTopBar: frame.top >= top.bottom,
        clearsStrip: frame.bottom <= strip.top,
      };
    })
    .toEqual({ clearsTopBar: true, clearsStrip: true });
  await expect
    .poll(async () => {
      const tile = await box(page, ".lb-strip button");
      return [tile.width, tile.height];
    })
    .toEqual([44, 44]);
});

test("at 1280px a captioned image fits between the top bar and its caption", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await openGrid(page, "body", false, "M", {
    body: '<figure><img src="/media/e2e/lightbox-images/1.svg" width="1600" height="1000" alt=""><figcaption>A ridge over the valley at dusk</figcaption></figure>',
  });
  await page.keyboard.press("i");
  await expect(page.locator("#lb-caption")).toHaveText(
    "A ridge over the valley at dusk",
  );
  await expect
    .poll(async () => {
      const [top, frame, caption] = await Promise.all([
        box(page, ".lb-top"),
        box(page, ".lb-frame"),
        box(page, ".lb-caption"),
      ]);
      return {
        clearsTopBar: frame.top >= top.bottom,
        clearsCaption: frame.bottom <= caption.top,
      };
    })
    .toEqual({ clearsTopBar: true, clearsCaption: true });
});

test.describe("on a touch screen", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true });

  test("a double-tap fills the height with a panorama", async ({ page }) => {
    await peekLead(page, 4000, 400);
    const overlay = page.locator(".lb-overlay");
    await page.touchscreen.tap(195, 422);
    await page.touchscreen.tap(195, 422);
    await expect(overlay).toHaveAttribute("data-zoom", "");
    await animationsFinished(page.locator(".lb-frame"));
    await expect
      .poll(async () => {
        const frame = await box(page, ".lb-frame");
        return [Math.round(frame.top), Math.round(frame.bottom)];
      })
      .toEqual([0, 844]);
  });
});

const longCaption = `${"A long caption that runs past two lines, ".repeat(7)}and ends here.`;

for (const width of [390, 1280])
  test(`a tap on a clamped caption shows all of it, and another folds it, at ${width}px`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 844 });
    await openGrid(page, "body", false, "M", {
      body: `<figure><img src="/media/e2e/lightbox-images/1.svg" width="1600" height="1000" alt=""><figcaption>${longCaption}</figcaption></figure>`,
    });
    await page.keyboard.press("i");
    const caption = page.locator("#lb-caption");
    await expect(caption).toHaveText(longCaption);
    const clipped = () =>
      caption.evaluate(
        (element) => element.scrollHeight - element.clientHeight > 1,
      );
    await expect.poll(clipped).toBe(true);
    await expect(caption).toHaveAttribute("aria-expanded", "false");
    await caption.click();
    await expect(caption).toHaveAttribute("aria-expanded", "true");
    await expect.poll(clipped).toBe(false);
    await expect(page.locator(".lb-overlay")).toBeVisible();
    await caption.click();
    await expect(caption).toHaveAttribute("aria-expanded", "false");
    await expect.poll(clipped).toBe(true);
  });

test("an open caption longer than 40% of the height scrolls", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const caption = longCaption.repeat(8);
  await openGrid(page, "body", false, "M", {
    body: `<figure><img src="/media/e2e/lightbox-images/1.svg" width="1600" height="1000" alt=""><figcaption>${caption}</figcaption></figure>`,
  });
  await page.keyboard.press("i");
  const text = page.locator("#lb-caption");
  await text.click();
  await expect(text).toHaveAttribute("aria-expanded", "true");
  await expect
    .poll(() =>
      text.evaluate((element) => ({
        height: Math.round(element.getBoundingClientRect().height),
        scrolls: element.scrollHeight > element.clientHeight,
        overflow: getComputedStyle(element).overflowY,
      })),
    )
    .toEqual({
      height: Math.round(844 * 0.4),
      scrolls: true,
      overflow: "auto",
    });
});

test("a caption that starts in Arabic reads right to left", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 844 });
  await openGrid(page, "body", false, "M", {
    body: '<figure><img src="/media/e2e/lightbox-images/1.svg" width="1600" height="1000" alt=""><figcaption>غروب الشمس over the ridge</figcaption></figure>',
  });
  await page.keyboard.press("i");
  const caption = page.locator("#lb-caption");
  await expect(caption).toHaveAttribute("dir", "auto");
  await expect(caption).toHaveCSS("direction", "rtl");
});

// The installed phone: a 34px home-indicator inset under the caption bar.
for (const captioned of [true, false])
  test(`the installed phone's grabber sits above the home indicator, ${captioned ? "under a caption" : "with no caption bar"}`, async ({
    page,
  }) => {
    const inset = 34;
    await page.setViewportSize({ width: 390, height: 844 });
    await openGrid(page, "body", false, "M", {
      body: `<figure><img src="/media/e2e/lightbox-images/1.svg" width="1600" height="1000" alt=""><figcaption>${captioned ? "A ridge at dusk" : ""}</figcaption></figure>`,
    });
    await simulateStatusBar(page, 47, inset);
    await activateStandalone(page);
    await page.keyboard.press("i");
    await expect(page.locator(".lb-overlay")).toBeVisible();
    await expect
      .poll(async () => (await box(page, ".lb-grabber")).bottom)
      .toBe(844 - (inset + 12));
    const bar = await page
      .locator(".lb-caption")
      .evaluate((footer) => getComputedStyle(footer).backgroundColor);
    expect(bar).toBe(captioned ? "rgba(6, 7, 8, 0.72)" : "rgba(0, 0, 0, 0)");
  });
