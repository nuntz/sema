import { openGrid } from "./grid-fixture";
import { openReader } from "./reader";
import { expect, test } from "./test";

// Which Item Next reaches is App's: it walks the grid the user is looking at,
// so this runs through the App (#88, #90). With Unread off that grid holds
// Read Items, and Next is named for what it does, never "unread" (#121, R9).

for (const width of [390, 1280]) {
  test(`with Unread off, Next reaches a Read Item under its own name at ${width}px`, async ({
    page,
  }) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    // openGrid turns Unread off with the desktop header's switch.
    await page.setViewportSize({ width: 1280, height: 800 });
    const { cell } = await openGrid(page, "body", false, "M", {
      second: "article",
      read: true,
    });
    await page.setViewportSize({ width, height: 800 });
    await cell.locator(".cell-main").focus();
    await page.keyboard.press("Enter");
    const reader = openReader(page);
    const title = reader.locator(".article h1");
    await expect(title).toHaveText("Image article");
    await expect(reader.locator(".article-next > span")).toHaveText("NEXT");

    // The visible Next: the header's on a desktop, the toolbar's on a phone.
    await reader
      .getByRole("button", { name: "Next item", exact: true })
      .filter({ visible: true })
      .click();
    await expect(title).toHaveText("Other article");
    await expect(
      reader.getByRole("button", { name: /unread/i }).filter({ visible: true }),
    ).toHaveCount(0);
  });
}
