import { phoneViewportMaxWidth } from "../src/viewport";
import { animationTimeline, startedAnimations } from "./animations";
import { openGrid } from "./grid-fixture";
import { openReader } from "./reader";
import { expect, type Locator, type Page, test } from "./test";
import { landscapePhone, line, touchGesture } from "./touch";

// The grid's action sheet and the reader's More sheet (#143): every row is
// reachable in a short window, the grid's sheet takes and returns focus, and
// both appear in place when a key opened them.

const gridSheet = (page: Page) =>
  page.getByRole("dialog", { name: "Actions for Image article" });

/** The centre of `locator`, read once the sheet has settled. */
async function centre(locator: Locator) {
  await expect
    .poll(() =>
      locator.evaluate((element) => {
        const rect = element.getBoundingClientRect();
        return rect.width > 0 && rect.bottom <= window.innerHeight;
      }),
    )
    .toBe(true);
  return locator.evaluate((element) => {
    const rect = element.getBoundingClientRect();
    return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 };
  });
}

/** Whether `locator` lies wholly inside the window. */
const inWindow = (locator: Locator) =>
  locator.evaluate((element) => {
    const rect = element.getBoundingClientRect();
    return rect.top >= 0 && rect.bottom <= window.innerHeight;
  });

test.describe("the grid's action sheet in a short window", () => {
  test.use({ hasTouch: true });

  for (const width of [phoneViewportMaxWidth - 1, landscapePhone.width]) {
    test(`scrolls to its last row and still drags away at ${width}×390`, async ({
      page,
    }) => {
      await page.setViewportSize({ width, height: 390 });
      // 24 characters, as long as a Destination's label runs.
      await openGrid(page, "image", false, "M", {
        sendLabel: "Send to the reading list",
      });
      await page.keyboard.press("Shift+F10");
      const sheet = gridSheet(page);
      await expect(sheet).toBeVisible();
      const send = sheet.getByRole("button", {
        name: "Send to the reading list",
      });
      const rows = sheet.getByRole("button");
      await expect(rows.last()).toHaveText("Send to the reading list");

      // A swipe up the rows, from the window's foot to its head, brings the
      // last one into the window.
      const { x } = await centre(rows.first());
      await touchGesture(page, [line({ x, y: 370 }, { x, y: 20 }, 10)]);
      await expect.poll(() => inWindow(send)).toBe(true);
      // Every row lies on the sheet's scroll, so each one scrolls into view.
      for (const row of await rows.all()) {
        await row.evaluate((element) =>
          element.scrollIntoView({ block: "nearest" }),
        );
        await expect.poll(() => inWindow(row)).toBe(true);
      }

      // Back at the top, a drag from the grabber dismisses it, the scrim
      // following the finger rather than trailing it.
      await sheet.evaluate((element) => element.scrollTo({ top: 0 }));
      const grabber = await centre(sheet.locator(".sheet-handle"));
      const session = await page.context().newCDPSession(page);
      const touch = (
        type: "touchStart" | "touchMove" | "touchEnd",
        y: number,
      ) =>
        session.send("Input.dispatchTouchEvent", {
          type,
          touchPoints: type === "touchEnd" ? [] : [{ x: grabber.x, y }],
        });
      await touch("touchStart", grabber.y);
      await touch("touchMove", grabber.y + 20);
      await touch("touchMove", grabber.y + 40);
      await expect(sheet).toHaveClass(/sheet-dragging/);
      await expect(page.locator(".sheet-scrim-visual")).toHaveCSS(
        "transition-duration",
        "0s",
      );
      await touch("touchMove", grabber.y + 160);
      await touch("touchEnd", grabber.y + 160);
      await session.detach();
      await expect(page.locator(".action-sheet-layer")).toHaveCount(0);
    });
  }
});

test("the grid's action sheet takes focus, keeps Tab and returns it to the cell", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const { cell } = await openGrid(page);
  await page.keyboard.press("Shift+F10");
  const sheet = gridSheet(page);
  await expect(sheet).toBeVisible();
  const rows = sheet.getByRole("button");
  await expect(rows.first()).toHaveText("View images");
  await expect(rows.first()).toBeFocused();

  // Shift+Tab from the first row wraps to the last, and Tab through every row
  // comes back to the first, never leaving the sheet.
  await page.keyboard.press("Shift+Tab");
  await expect(rows.last()).toBeFocused();
  const count = await rows.count();
  for (let step = 0; step < count; step++) {
    await page.keyboard.press("Tab");
    await expect
      .poll(() =>
        sheet.evaluate((element) => element.contains(document.activeElement)),
      )
      .toBe(true);
  }
  await expect(rows.last()).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(rows.first()).toBeFocused();

  await page.keyboard.press("Escape");
  await expect(sheet).toHaveCount(0);
  await expect(cell.locator(".cell-main")).toBeFocused();
});

test("the reader's More sheet keeps Tab inside", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await openGrid(page);
  await page.keyboard.press("Enter");
  const more = openReader(page)
    .locator(".reader-bottom-actions")
    .getByRole("button", { name: "More actions" });
  await more.focus();
  await page.keyboard.press("Enter");
  const sheet = page.locator(".reader-action-sheet");
  await expect(sheet).toBeVisible();
  const rows = sheet.getByRole("button");
  await rows.first().focus();

  // Shift+Tab from the first row wraps to the last, and Tab from the last
  // comes back to the first, never reaching the reader under the sheet.
  await page.keyboard.press("Shift+Tab");
  await expect(rows.last()).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(rows.first()).toBeFocused();
});

// A tap on the scrim closes the sheet and nothing under it: closing on the
// press handed the rest of the tap to the cell under the scrim, which opened
// its reader (#147 S3).
test.describe("the grid's action sheet under touch", () => {
  test.use({ hasTouch: true, viewport: { width: 390, height: 844 } });

  test("a tap on the scrim over a cell closes the sheet and opens nothing", async ({
    page,
  }) => {
    const { cell } = await openGrid(page);
    await page.keyboard.press("Shift+F10");
    const sheet = gridSheet(page);
    await expect(sheet).toBeVisible();
    const { x, y } = await centre(cell.locator(".cell-main"));
    await page.touchscreen.tap(x, y);
    await expect(sheet).toHaveCount(0);
    // Focus back on the cell shows the tap has landed: had it opened the
    // reader, focus would be there, and the cell Read.
    await expect(cell.locator(".cell-main")).toBeFocused();
    await expect(openReader(page)).toHaveCount(0);
    await expect(cell.locator(".cell-main")).not.toHaveAttribute(
      "aria-label",
      /, read$/,
    );
  });
});

// The reader's More sheet closes the same way, so a tap on its scrim over the
// reader's Back closes the sheet and leaves the reader open (#147 S3).
test.describe("the reader's More sheet under touch", () => {
  test.use({ hasTouch: true, viewport: { width: 390, height: 844 } });

  test("a tap on the scrim over Back closes the sheet and keeps the reader", async ({
    page,
  }) => {
    await openGrid(page);
    await page.keyboard.press("Enter");
    const reader = openReader(page);
    await expect(reader).toBeVisible();
    const back = reader.getByRole("button", { name: "Back to grid" });
    const { x, y } = await centre(back);
    const more = reader
      .locator(".reader-bottom-actions")
      .getByRole("button", { name: "More actions" });
    await more.tap();
    const sheet = page.locator(".reader-action-sheet");
    await expect(sheet).toBeVisible();
    await page.touchscreen.tap(x, y);
    await expect(sheet).toHaveCount(0);
    // Focus back on More shows the tap has landed: had it reached Back, the
    // reader would be closing.
    await expect(more).toBeFocused();
    await expect(openReader(page)).toBeVisible();
  });
});

// Both sheets are occasional surfaces (input-modality.ts): a key opens them in
// place, a finger slides them in. Each step holds the animation timeline, so a
// poll reads the first frame of whatever the step started.
test.describe("action sheet motion", () => {
  test("the grid's sheet appears in place for Shift+F10", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await openGrid(page);
    const hold = await animationTimeline(page);

    await hold(true);
    await page.keyboard.press("Shift+F10");
    await expect(gridSheet(page)).toBeVisible();
    await expect
      .poll(() => startedAnimations(page.locator(".action-sheet-layer")))
      .toEqual([]);
  });

  test("the reader's More sheet appears in place for Enter", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await openGrid(page);
    await page.keyboard.press("Enter");
    const more = openReader(page)
      .locator(".reader-bottom-actions")
      .getByRole("button", { name: "More actions" });
    await more.focus();
    const hold = await animationTimeline(page);

    await hold(true);
    await page.keyboard.press("Enter");
    await expect(page.locator(".reader-action-sheet")).toBeVisible();
    await expect
      .poll(() => startedAnimations(page.locator(".action-sheet-layer")))
      .toEqual([]);
  });
});

test.describe("action sheet motion by touch", () => {
  test.use({ hasTouch: true });

  test("the grid's sheet slides in for a long press", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    const { cell } = await openGrid(page);
    const hold = await animationTimeline(page);
    const press = await centre(cell.locator(".cell-main"));
    const session = await page.context().newCDPSession(page);

    await hold(true);
    await session.send("Input.dispatchTouchEvent", {
      type: "touchStart",
      touchPoints: [press],
    });
    await expect(gridSheet(page)).toBeVisible();
    await session.send("Input.dispatchTouchEvent", {
      type: "touchEnd",
      touchPoints: [],
    });
    await session.detach();
    await expect
      .poll(() => startedAnimations(page.locator(".action-sheet-layer")))
      .toEqual([
        "sheet-in on .action-sheet.refined-sheet",
        "sheet-scrim-in on .sheet-scrim-visual",
      ]);
  });

  test("the reader's More sheet slides in for a tap", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await openGrid(page);
    await page.keyboard.press("Enter");
    const more = openReader(page)
      .locator(".reader-bottom-actions")
      .getByRole("button", { name: "More actions" });
    await expect(more).toBeVisible();
    const hold = await animationTimeline(page);

    await hold(true);
    await more.tap();
    await expect(page.locator(".reader-action-sheet")).toBeVisible();
    await expect
      .poll(() => startedAnimations(page.locator(".action-sheet-layer")))
      .toEqual([
        "sheet-in on .action-sheet.reader-action-sheet",
        "sheet-scrim-in on .sheet-scrim-visual",
      ]);
  });
});
