import { animationsFinished } from "./animations";
import { openGrid } from "./grid-fixture";
import { simulateSafeArea } from "./standalone";
import { expect, type Page, test } from "./test";
import { landscapePhone } from "./touch";
import { stubYouTube } from "./youtube-stub";

// The Dock's place and layering (#221): it keeps its gap from every edge,
// never hides the grid's end, and beside an Overlay answers only to its own
// buttons without disturbing that Overlay (GLOSSARY, Dock).

const docked = (page: Page) => page.locator('.video-stage[data-mode="dock"]');
const player = (page: Page) => page.locator(".video-stage iframe");

async function dockFromPeek(page: Page) {
  await page.keyboard.press("i");
  await expect(player(page)).toHaveAttribute("data-state", "1");
  await page.keyboard.press("Escape");
  await expect(docked(page)).toBeVisible();
}

/** The Dock's own `--dock-gap`, in pixels. */
const dockGap = (page: Page) =>
  docked(page).evaluate((element) =>
    Number.parseFloat(getComputedStyle(element).getPropertyValue("--dock-gap")),
  );

test.describe("on a phone on its side", () => {
  test.use({ viewport: landscapePhone, hasTouch: true });

  // Its bottom adds the gap to the inset; so does its right edge (PD2-19).
  test("with 47px side insets, the Dock's right edge is --dock-gap inside the safe edge", async ({
    page,
  }) => {
    const inset = 47;
    await stubYouTube(page);
    await openGrid(page, "youtube");
    await simulateSafeArea(page, { left: inset, right: inset });
    await dockFromPeek(page);
    await animationsFinished(docked(page));
    const gap = await dockGap(page);
    expect(gap).toBeGreaterThan(0);
    await expect
      .poll(() =>
        docked(page).evaluate(
          (element) => innerWidth - element.getBoundingClientRect().right,
        ),
      )
      .toBe(inset + gap);
  });
});
