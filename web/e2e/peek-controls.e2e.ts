import { openGrid } from "./grid-fixture";
import { expect, type Page, test } from "./test";
import { stubYouTube } from "./youtube-stub";

// Every Peek and Dock control names itself and its key, Zoom is offered only
// when it helps, and the `?` card covers both Peeks (#219).

const player = (page: Page) => page.locator(".video-stage iframe");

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
