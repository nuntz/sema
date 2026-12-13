import { openGrid } from "./grid-fixture";
import { openReader } from "./reader";
import { expect, type Locator, type Page, test } from "./test";

// `?` over an action sheet opens keyboard help on top of it (#208): help
// covers the sheet at the screen's corners and centre, a click outside help
// closes help and leaves the sheet, and Escape closes help, then the sheet.

const help = (page: Page) => page.getByRole("dialog", { name: "Keyboard" });

const sheets: {
  name: string;
  open(page: Page): Promise<Locator>;
}[] = [
  {
    name: "the grid's action sheet",
    async open(page) {
      await openGrid(page);
      await page.keyboard.press("Shift+F10");
      return page.getByRole("dialog", { name: "Actions for Image article" });
    },
  },
  {
    name: "the reader's More sheet",
    async open(page) {
      await openGrid(page);
      await page.keyboard.press("Enter");
      const more = openReader(page)
        .locator(".reader-bottom-actions")
        .getByRole("button", { name: "More actions" });
      await more.focus();
      await page.keyboard.press("Enter");
      return page.locator(".reader-action-sheet");
    },
  },
];

/** Which layer is topmost at each corner, 2px in, and at the centre. */
const topmostAt = (page: Page) =>
  page.evaluate(() => {
    const w = window.innerWidth,
      h = window.innerHeight;
    const points = [
      [2, 2],
      [w - 2, 2],
      [2, h - 2],
      [w - 2, h - 2],
      [w / 2, h / 2],
    ];
    return points.map(([x, y]) => {
      const hit = document.elementFromPoint(x, y);
      return hit?.closest(".modal-backdrop")
        ? "help"
        : (hit?.closest(".action-sheet-layer") ? "sheet" : hit?.className) ||
            "none";
    });
  });

for (const sheet of sheets) {
  test.describe(`keyboard help over ${sheet.name}`, () => {
    test.use({ viewport: { width: 390, height: 844 } });

    test("is topmost at the corners and centre", async ({ page }) => {
      const layer = await sheet.open(page);
      await expect(layer).toBeVisible();
      await page.keyboard.press("?");
      await expect(help(page)).toBeVisible();
      await expect.poll(() => topmostAt(page)).toEqual(Array(5).fill("help"));
    });

    test("an outside click closes help and leaves the sheet", async ({
      page,
    }) => {
      const layer = await sheet.open(page);
      await expect(layer).toBeVisible();
      await page.keyboard.press("?");
      await expect(help(page)).toBeVisible();
      // The backdrop's left gutter, outside the help card, over the sheet.
      await page.mouse.click(6, 822);
      await expect(help(page)).toHaveCount(0);
      await expect(layer).toBeVisible();
      await expect
        .poll(() =>
          layer.evaluate((element) => element.contains(document.activeElement)),
        )
        .toBe(true);
    });

    test("Escape closes help, then the sheet", async ({ page }) => {
      const layer = await sheet.open(page);
      await expect(layer).toBeVisible();
      await page.keyboard.press("?");
      await expect(help(page)).toBeVisible();
      await page.keyboard.press("Escape");
      await expect(help(page)).toHaveCount(0);
      await expect(layer).toBeVisible();
      await page.keyboard.press("Escape");
      await expect(layer).toHaveCount(0);
    });
  });
}
