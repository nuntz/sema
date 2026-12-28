import { expect, type Locator, type Page } from "./test";

/** Presses Tab, as the user does, until `control` has focus, and fails if it
 * hasn't after `steps` presses. A Peek keeps Tab within its own visible
 * controls, so a few presses reach any of them. */
export async function tabTo(
  page: Page,
  control: Locator,
  steps = 12,
): Promise<void> {
  for (let step = 0; step < steps; step++) {
    if (await control.evaluate((element) => element === document.activeElement))
      return;
    await page.keyboard.press("Tab");
  }
  await expect(control).toBeFocused();
}

/** The ways a cell's action is pressed: by its key while it holds focus, or
 * by a click, the pointer over `cell` first so its action row takes it. */
export const presses = {
  Enter: async (_cell: Locator, control: Locator) => {
    await control.focus();
    await control.page().keyboard.press("Enter");
  },
  Space: async (_cell: Locator, control: Locator) => {
    await control.focus();
    await control.page().keyboard.press("Space");
  },
  "a click": async (cell: Locator, control: Locator) => {
    await cell.hover();
    await control.click();
  },
};

/** Tab from `last`, a modal surface's last visible stop, wraps to `first`,
 * and Shift+Tab from `first` wraps back to `last`. */
export async function expectTabWraps(
  page: Page,
  first: Locator,
  last: Locator,
): Promise<void> {
  await last.focus();
  await page.keyboard.press("Tab");
  await expect(first).toBeFocused();
  await page.keyboard.press("Shift+Tab");
  await expect(last).toBeFocused();
}

/** Waits two frames, in which the browser reports a hover to whatever a scroll
 * has just brought under a mouse at rest. */
export const restingHover = (page: Page) =>
  page.evaluate(
    () =>
      new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
      ),
  );
