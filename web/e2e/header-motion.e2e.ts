import { compactHeaderMaxWidth } from "../src/viewport";
import {
  animationsFinished,
  animationTimeline,
  startedAnimations,
} from "./animations";
import { openGrid } from "./grid-fixture";
import { expect, type Page, test } from "./test";

// Search, the filter sheet and the More sheet are occasional surfaces
// (input-modality.ts): a key opens and closes them in place, a pointer or a
// finger moves them (#113).
// Each step holds the animation timeline, so a poll reads the first frame of
// whatever the step started, and a transition that ran would stay listed.
test.describe("header surface motion", () => {
  test("Search appears in place by key and moves for a pointer", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await openGrid(page);
    const header = page.locator(".app-header");
    const field = page.locator(".search-field");
    const hold = await animationTimeline(page);

    await hold(true);
    await page.keyboard.press("/");
    await expect(field).toBeVisible();
    await expect(page.locator(".search-field input")).toBeFocused();
    await expect.poll(() => startedAnimations(header)).toEqual([]);
    await page.keyboard.press("Escape");
    await expect(field).toHaveCount(0);
    await expect.poll(() => startedAnimations(header)).toEqual([]);

    await page.getByRole("button", { name: "Search", exact: true }).click();
    await expect(field).toBeVisible();
    await expect
      .poll(() => startedAnimations(header))
      .toEqual([
        "transition:opacity on .grid-tag-filter",
        "transition:opacity on .header-display-controls",
        "transition:width on .search-slot.open",
      ]);
    // Each change goes by its own input: Escape closes a clicked Search in place.
    // The mouse leaves first, so the returning Search button shows no tooltip.
    await hold(false);
    await animationsFinished(header, { subtree: true });
    await page.mouse.move(640, 600);
    await hold(true);
    await page.keyboard.press("Escape");
    await expect(field).toHaveCount(0);
    await expect.poll(() => startedAnimations(header)).toEqual([]);
  });

  test("the filter sheet appears in place by key", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await openGrid(page);
    const hold = await animationTimeline(page);
    const sheet = page.getByRole("dialog", { name: "Filter", exact: true });

    await hold(true);
    await page.locator(".header-filter-summary").focus();
    await page.keyboard.press("Enter");
    await expect(sheet).toBeVisible();
    await expect(
      page.getByRole("button", { name: "Close filter" }),
    ).toBeFocused();
    await expect
      .poll(() => startedAnimations(page.locator(".action-sheet-layer")))
      .toEqual([]);
  });

  test("the More sheet appears in place by key", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await openGrid(page);
    const hold = await animationTimeline(page);
    const sheet = page.getByRole("dialog", { name: "More options" });

    await hold(true);
    await page.getByRole("button", { name: "More", exact: true }).focus();
    await page.keyboard.press("Enter");
    await expect(sheet).toBeVisible();
    await expect(
      page.getByRole("button", { name: "Close more options" }).last(),
    ).toBeFocused();
    await expect
      .poll(() => startedAnimations(page.locator(".action-sheet-layer")))
      .toEqual([]);
  });
});

test.describe("header surface motion by touch", () => {
  test.use({ hasTouch: true });

  test("the filter sheet slides in for a tap", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await openGrid(page);
    const hold = await animationTimeline(page);
    const sheet = page.getByRole("dialog", { name: "Filter", exact: true });

    await hold(true);
    await page.locator(".header-filter-summary").tap();
    await expect(sheet).toBeVisible();
    await expect
      .poll(() => startedAnimations(page.locator(".action-sheet-layer")))
      .toEqual([
        "sheet-in on .action-sheet.header-sheet.filter-sheet",
        "sheet-scrim-in on .sheet-scrim-visual",
      ]);
  });

  test("the More sheet slides in for a tap", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await openGrid(page);
    const hold = await animationTimeline(page);
    const sheet = page.getByRole("dialog", { name: "More options" });

    await hold(true);
    await page.getByRole("button", { name: "More", exact: true }).tap();
    await expect(sheet).toBeVisible();
    await expect
      .poll(() => startedAnimations(page.locator(".action-sheet-layer")))
      .toEqual([
        "sheet-in on .action-sheet.header-sheet.more-sheet",
        "sheet-scrim-in on .sheet-scrim-visual",
      ]);
  });
});

// From 860px up the Search field is 280px, wide enough for its whole
// placeholder beside the `esc` hint; below that edge it keeps its compact
// width (#113).
test.describe("Search field width", () => {
  const measureSearch = (page: Page) =>
    page.locator(".search-field").evaluate((field) => {
      const input = field.querySelector("input") as HTMLInputElement;
      const kbd = field.querySelector("kbd") as HTMLElement;
      const style = getComputedStyle(input);
      const context = document.createElement("canvas").getContext("2d");
      if (!context) throw new Error("No canvas context");
      context.font = style.font;
      const room =
        input.clientWidth -
        Number.parseFloat(style.paddingLeft) -
        Number.parseFloat(style.paddingRight);
      return {
        width: Math.round(field.getBoundingClientRect().width),
        placeholderFits:
          context.measureText(input.placeholder).width <= room &&
          input.getBoundingClientRect().right <=
            kbd.getBoundingClientRect().left,
      };
    });

  for (const width of [compactHeaderMaxWidth, 1280]) {
    test(`is 280px with its whole placeholder at ${width}px`, async ({
      page,
    }) => {
      await page.setViewportSize({ width, height: 800 });
      await openGrid(page);
      await page.keyboard.press("/");
      await expect(page.locator(".search-field input")).toBeFocused();
      await expect
        .poll(() => measureSearch(page))
        .toEqual({ width: 280, placeholderFits: true });
    });
  }

  // Below 860px an open Search takes the row after the brand (#196): the
  // header's 20px edges, its 60px brand slot and the 24px gap after it.
  test("takes the row after the brand just below 860px", async ({ page }) => {
    const width = compactHeaderMaxWidth - 1;
    await page.setViewportSize({ width, height: 800 });
    await openGrid(page);
    await page.keyboard.press("/");
    await expect(page.locator(".search-field input")).toBeFocused();
    await expect
      .poll(() => measureSearch(page))
      .toEqual({ width: width - 2 * 20 - 60 - 24, placeholderFits: true });
  });
});
