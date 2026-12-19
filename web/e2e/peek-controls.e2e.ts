import { animationsFinished } from "./animations";
import { openGrid } from "./grid-fixture";
import { routeSizedImages } from "./peek-images";
import { expect, type Locator, type Page, test } from "./test";
import { stubYouTube } from "./youtube-stub";

// Every Peek and Dock control names itself and its key, Zoom is offered only
// when it helps, and the `?` card covers both Peeks (#219).

const player = (page: Page) => page.locator(".video-stage iframe");

/** Opens the Peek by key on a lead of the given stored and decoded size. */
async function peekLead(page: Page, width: number, height: number) {
  await routeSizedImages(page);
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
  // Enter presses the card's focused Close, as any button.
  await page.keyboard.press("?");
  await page.keyboard.press("Enter");
  await expect(card).toHaveCount(0);
  await expect(peek).toBeVisible();
});

test("Zoom in is absent where zooming would scale the image under 1.1×", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await peekLead(page, 1080, 720);
  const overlay = page.locator(".lb-overlay");
  // The image fits all but a few pixels of its natural width.
  const fitted = await frameBox(page);
  expect(1080 / fitted.width).toBeGreaterThan(1);
  expect(1080 / fitted.width).toBeLessThan(1.1);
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

// The decoded size follows the fit: once a resize refits the image, z stops
// at its new 1:1, where the frame paints the image's own 3000px (#212).
test("at 1280 z zooms a body image to 1:1 at its decoded size after the viewport narrows", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 844 });
  await routeSizedImages(page);
  await openGrid(page, "body", false, "M", {
    body: '<p>Article body</p><img src="/media/e2e/peek/3000x1500.svg" width="3000" height="1500" alt="Wide">',
  });
  await page.keyboard.press("i");
  await expect
    .poll(() =>
      page
        .locator(".lb-image")
        .first()
        .evaluate((image) => (image as HTMLImageElement).naturalWidth),
    )
    .toBe(3000);
  const wide = (await frameBox(page)).width;
  await page.setViewportSize({ width: 900, height: 844 });
  await expect
    .poll(async () => (await frameBox(page)).width)
    .toBeLessThan(wide - 100);
  await page.keyboard.press("z");
  await expect(page.locator(".lb-overlay")).toHaveAttribute("data-zoom", "");
  await expect
    .poll(async () => Math.round((await frameBox(page)).width))
    .toBe(3000);
  await expect(page.locator(".lb-ratio")).toHaveText("1:1");
});

/** Hovers `control` and finds its Tooltip naming it and its key, drawn whole
 * inside the viewport and inside `within` when given. */
async function expectTooltip(
  control: Locator,
  name: string,
  key: string,
  /** A selector for an ancestor the Tooltip must stay inside. */
  within?: string,
) {
  await control.hover();
  const tooltip = control.locator(".tooltip-bubble");
  // The Tooltip shows after a 450ms delay, which SEMA_E2E_STRESS=animation
  // plays at a tenth of its speed.
  await expect(tooltip).toBeVisible({ timeout: 10_000 });
  await expect(tooltip).toHaveText(`${name}${key}`);
  await expect(tooltip.locator("kbd")).toHaveText(key);
  // The control's name holds the name it shows, so a voice command saying
  // what the Tooltip reads finds it (WCAG 2.5.3, label in name).
  await expect(control).toHaveAccessibleName(
    new RegExp(name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")),
  );
  // How far the Tooltip spills past the viewport or `within`, left and right.
  const spill = () =>
    tooltip.evaluate((bubble, selector) => {
      const box = bubble.getBoundingClientRect();
      const bounds = selector
        ? bubble.closest(selector)?.getBoundingClientRect()
        : undefined;
      const left = Math.max(0, bounds?.left ?? 0);
      const right = Math.min(window.innerWidth, bounds?.right ?? Infinity);
      return [
        Math.max(0, Math.ceil(left - box.left)),
        Math.max(0, Math.ceil(box.right - right)),
      ];
    }, within);
  await expect.poll(spill).toEqual([0, 0]);
  // No other shown Tooltip, as focused Close's, overlaps it.
  const overlapping = () =>
    tooltip.evaluate((bubble) => {
      const box = bubble.getBoundingClientRect();
      return Array.from(document.querySelectorAll(".tooltip-bubble")).filter(
        (other) => {
          if (
            other === bubble ||
            getComputedStyle(other).visibility !== "visible"
          )
            return false;
          const near = other.getBoundingClientRect();
          return (
            near.left < box.right &&
            box.left < near.right &&
            near.top < box.bottom &&
            box.top < near.bottom
          );
        },
      ).length;
    });
  await expect.poll(overlapping).toBe(0);
}

test.describe("each Peek and Dock control's Tooltip names it and its key", () => {
  test.use({ viewport: { width: 1280, height: 844 } });

  test("in the image Peek", async ({ page }) => {
    await openGrid(page);
    await page.keyboard.press("i");
    const overlay = page.locator(".lb-overlay");
    await expect(overlay).toBeVisible();
    const button = (name: string) =>
      overlay.getByRole("button", { name, exact: true });
    // Tabbed to, a control shows its Tooltip for keys too.
    await page.keyboard.press("Shift+Tab");
    await page.keyboard.press("Tab");
    await expect(button("Close Peek")).toBeFocused();
    await expect(button("Close Peek").locator(".tooltip-bubble")).toBeVisible({
      timeout: 10_000,
    });
    for (const [control, name, key] of [
      ["Previous image", "Previous image", "←"],
      ["Next image", "Next image", "→"],
      ["Zoom in", "Zoom in", "z"],
      ["Open original", "Open original", "v"],
      ["Flip to reader", "Flip to reader", "o"],
      ["Close Peek", "Close", "Esc"],
    ] as const)
      await expectTooltip(button(control), name, key);
    await page.keyboard.press("?");
    await expectTooltip(button("Close image keyboard help"), "Close", "Esc");
  });

  test("in the video Peek and the Dock", async ({ page }) => {
    await stubYouTube(page);
    await openGrid(page, "youtube");
    await page.keyboard.press("i");
    await expect(player(page)).toHaveAttribute("data-state", "1");
    const stage = page.locator(".video-stage");
    await expectTooltip(
      stage.getByRole("button", { name: "Flip to reader" }),
      "Flip to reader",
      "o",
    );
    await expectTooltip(
      stage.getByRole("button", { name: "Close Peek" }),
      "Close",
      "Esc",
    );
    await page.keyboard.press("Escape");
    const dock = page.locator('.video-stage[data-mode="dock"]');
    await expect(dock).toBeVisible();
    await animationsFinished(dock);
    const expand = dock.getByRole("button", { name: "Expand the Dock" });
    // Expand leaves the Dock for the Peek: it shrinks nothing to fullscreen.
    await expect(expand.locator("svg")).toHaveClass(/lucide-shrink/);
    await expectTooltip(expand, "Expand", "d", ".video-stage");
    await expectTooltip(
      dock.getByRole("button", { name: "Close the Dock" }),
      "Close the Dock",
      "Shift+D",
      ".video-stage",
    );
  });
});

test.describe("no Peek or Dock Tooltip shows under touch at 390px", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true });

  /** Every Tooltip in `scope`, `count` of them, computes to no box. */
  const expectNoTooltips = async (scope: Locator, count: number) => {
    const tooltips = scope.locator(".tooltip-bubble");
    await expect(tooltips).toHaveCount(count);
    for (const tooltip of await tooltips.all())
      await expect(tooltip).toHaveCSS("display", "none");
  };

  test("in the image Peek", async ({ page }) => {
    await openGrid(page);
    await page.keyboard.press("i");
    const overlay = page.locator(".lb-overlay");
    await expect(overlay).toBeVisible();
    // Zoom in, Open original, Flip to reader and Close: a phone has no nav zones.
    await expectNoTooltips(overlay, 4);
    await overlay.getByRole("button", { name: "Zoom in" }).tap();
    await expect(overlay).toHaveAttribute("data-zoom", "");
    await expectNoTooltips(overlay, 4);
  });

  test("in the video Peek and the Dock", async ({ page }) => {
    await stubYouTube(page);
    await openGrid(page, "youtube");
    await page.keyboard.press("i");
    await expect(player(page)).toHaveAttribute("data-state", "1");
    const stage = page.locator(".video-stage");
    await expectNoTooltips(stage, 2);
    await page.keyboard.press("Escape");
    await expect(page.locator('.video-stage[data-mode="dock"]')).toBeVisible();
    await expectNoTooltips(stage, 2);
  });
});
