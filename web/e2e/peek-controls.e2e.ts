import { openGrid } from "./grid-fixture";
import { expect, type Page, test } from "./test";
import { stubYouTube } from "./youtube-stub";

// Every Peek and Dock control names itself and its key, Zoom is offered only
// when it helps, and the `?` card covers both Peeks (#219).

const player = (page: Page) => page.locator(".video-stage iframe");

const svg = (width: number, height: number) =>
  `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}"><path fill="#52697c" d="M0 0h${width}v${height}H0z"/></svg>`;

/** Opens the Peek by key on a lead of the given stored and decoded size. */
async function peekLead(page: Page, width: number, height: number) {
  await page.route("**/media/e2e/peek/*.svg", (route) => {
    const [, w, h] = /(\d+)x(\d+)\.svg/.exec(route.request().url()) ?? [];
    return route.fulfill({
      contentType: "image/svg+xml",
      body: svg(Number(w), Number(h)),
    });
  });
  await openGrid(page, "image", false, "M", {
    lead: {
      media_url: `/media/e2e/peek/${width}x${height}.svg`,
      media_variants: [],
      media_w: width,
      media_h: height,
    },
    body: "<p>Only text</p>",
  });
  await page.keyboard.press("i");
  await expect
    .poll(() =>
      page
        .locator(".lb-image")
        .first()
        .evaluate((image) => (image as HTMLImageElement).naturalWidth),
    )
    .toBe(width);
}

const frameBox = (page: Page) =>
  page.locator(".lb-frame").evaluate((frame) => {
    const { width, height } = frame.getBoundingClientRect();
    return { width, height };
  });

test("the keymap's Peek group lists o", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 844 });
  await openGrid(page);
  await page.keyboard.press("?");
  const peek = page.getByRole("region", { name: "Peek", exact: true });
  await expect(
    peek.locator(".key-row", { hasText: "Flip to reader" }).locator("kbd"),
  ).toHaveText("o");
});

test("? in the video Peek opens its own card, and Escape closes the card first", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 844 });
  await stubYouTube(page);
  await openGrid(page, "youtube");
  await page.keyboard.press("i");
  await expect(player(page)).toHaveAttribute("data-state", "1");
  const peek = page.locator(".video-peek");
  await peek.focus();
  await page.keyboard.press("?");
  const card = page.getByRole("region", { name: "Video keyboard help" });
  await expect(card).toBeVisible();
  const rows = card.locator("dl > div");
  await expect(rows.locator("dt")).toHaveText([
    "Space",
    "o",
    "Escape / i",
    "Tab / Shift+Tab",
    "?",
  ]);
  await expect(rows.locator("dd")).toHaveText([
    "Pause / resume",
    "Flip to reader",
    "Close Peek · a playing video Docks",
    "Cycle Peek controls",
    "Show / hide this card",
  ]);
  await expect(
    card.getByRole("button", { name: "Close video keyboard help" }),
  ).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(card).toHaveCount(0);
  await expect(peek).toBeVisible();
  await expect(peek).toBeFocused();
  await page.keyboard.press("?");
  await expect(card).toBeVisible();
  await page.keyboard.press("?");
  await expect(card).toHaveCount(0);
  await expect(peek).toBeVisible();
});

test("Zoom in is absent where zooming would scale the image under 1.1×", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await peekLead(page, 1200, 800);
  const overlay = page.locator(".lb-overlay");
  // The image fits all but a few pixels of its natural width.
  const fitted = await frameBox(page);
  expect(1200 / fitted.width).toBeGreaterThan(1);
  expect(1200 / fitted.width).toBeLessThan(1.1);
  await expect(page.getByRole("button", { name: "Close Peek" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Zoom in" })).toHaveCount(0);
  await page.keyboard.press("z");
  await expect(overlay).not.toHaveAttribute("data-zoom", "");
  await expect(page.locator(".lb-ratio")).toHaveCount(0);
});

test("Zoom in shows where zooming scales the image by 1.1× or more", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await peekLead(page, 1400, 933);
  const fitted = await frameBox(page);
  expect(1400 / fitted.width).toBeGreaterThanOrEqual(1.1);
  await expect(page.getByRole("button", { name: "Zoom in" })).toBeVisible();
});

test("z at phone width takes a panorama to fill the height, as a double-tap does", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await peekLead(page, 20000, 400);
  const view = await page
    .locator(".lb-overlay")
    .evaluate((overlay) => overlay.getBoundingClientRect().height);
  await page.keyboard.press("z");
  await expect(page.locator(".lb-overlay")).toHaveAttribute("data-zoom", "");
  await expect
    .poll(async () => Math.round((await frameBox(page)).height))
    .toBe(Math.round(view));
});
