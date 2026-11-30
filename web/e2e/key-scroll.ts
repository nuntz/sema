import { expect, type Locator, type Page } from "./test";

/** Presses a key the browser scrolls `scroller` by (Home, End, PageUp,
 * PageDown, Space, the arrows) and waits for that scroll to end. Chromium
 * animates those scrolls even under reduced motion, and `scrollTop` reads the
 * target a frame before the animation ends: a key pressed in that frame is
 * lost to it (#116). */
export async function pressToScroll(
  page: Page,
  scroller: Locator,
  key: string,
): Promise<void> {
  const ends = () =>
    scroller.evaluate((element: HTMLElement) =>
      Number(element.dataset.e2eScrollEnds ?? 0),
    );
  await scroller.evaluate((element: HTMLElement) => {
    if (element.dataset.e2eScrollEnds) return;
    element.dataset.e2eScrollEnds = "0";
    element.addEventListener("scrollend", () => {
      element.dataset.e2eScrollEnds = String(
        Number(element.dataset.e2eScrollEnds) + 1,
      );
    });
  });
  const before = await ends();
  await page.keyboard.press(key);
  await expect.poll(ends).toBeGreaterThan(before);
}
