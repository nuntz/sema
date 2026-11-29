import { phoneViewportMaxWidth } from "../src/viewport";
import { openGrid } from "./grid-fixture";
import { openReader } from "./reader";
import { expect, test } from "./test";

// The desktop reader header's More menu is an Overlay over the reader, and
// which keys reach it is App's (#117, R8), so this runs through the App (#88,
// #90). At 724px a long Feed name moves copy link, similar and original into
// More (#120, R3).
test("the reader's More menu closes before the reader and quiets App's keys", async ({
  page,
}) => {
  await page.setViewportSize({ width: phoneViewportMaxWidth, height: 800 });
  await page.emulateMedia({ reducedMotion: "reduce" });
  await openGrid(page, "body", false, "M", {
    second: "article",
    feedTitle: "Daily reports from a very long publication name",
  });
  await page.keyboard.press("Enter");
  const reader = openReader(page);
  const title = reader.locator(".article h1");
  await expect(title).toHaveText("Image article");
  const more = reader.getByRole("button", { name: "More actions" });
  const menu = page.getByRole("menu", { name: "More actions" });
  const items = menu.getByRole("menuitem");
  const help = page.getByRole("dialog", { name: "Keyboard", exact: true });

  // App's keys stay quiet while the menu is open: Next and help.
  await more.click();
  await expect(items.first()).toBeFocused();
  await page.keyboard.press("j");
  await page.keyboard.press("?");
  // Escape closes the menu, and only the menu.
  await page.keyboard.press("Escape");
  await expect(menu).toHaveCount(0);
  await expect(more).toBeFocused();
  await expect(title).toHaveText("Image article");
  await expect(help).toHaveCount(0);
  // With the menu closed the same keys act, so they reached the page above.
  await page.keyboard.press("?");
  await expect(help).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(help).toHaveCount(0);
  await page.keyboard.press("j");
  await expect(title).toHaveText("Other article");

  // Back closes the menu, then the reader.
  await more.click();
  await expect(items.first()).toBeFocused();
  await page.goBack();
  await expect(menu).toHaveCount(0);
  await expect(title).toHaveText("Other article");
  await expect(more).toBeVisible();
  await page.goBack();
  await expect(page.locator(".reader")).toHaveCount(0);
});
