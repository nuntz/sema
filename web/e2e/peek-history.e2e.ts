import { openGrid } from "./grid-fixture";
import { openReader } from "./reader";
import { expect, type Page, test } from "./test";

// Back and Forward move exactly one layer, and no history entry is dead
// (#214): Forward onto an entry Back has closed closes nothing under it, and
// the Back after it closes the next layer down, not nothing.

type Input = "mouse" | "touch";

const press = (input: Input) => (target: ReturnType<Page["locator"]>) =>
  input === "touch" ? target.tap() : target.click();

/** Resolves on the page's next frame, after the popstate a traversal fired. */
const nextFrame = (page: Page) =>
  page.evaluate(
    () => new Promise((resolve) => requestAnimationFrame(() => resolve(null))),
  );

/** Opens the reader on the grid's Item, then the reader's Peek on its first
 * body image. */
async function openReaderPeek(page: Page, input: Input) {
  const { cell } = await openGrid(page);
  await press(input)(cell.locator(".cell-main"));
  const reader = openReader(page);
  await expect(reader).toBeVisible();
  const image = reader.locator(".article-body img.lb-openable").first();
  await image.scrollIntoViewIfNeeded();
  await press(input)(image);
  await expect(page.locator(".lb-overlay")).toBeVisible();
  return { cell, reader };
}

for (const [width, input] of [
  [1280, "mouse"],
  [390, "touch"],
] as const) {
  test.describe(`at ${width}px by ${input}`, () => {
    test.use({
      viewport: { width, height: 844 },
      hasTouch: input === "touch",
    });

    test("Back then Forward from the reader's Peek leaves the reader open", async ({
      page,
    }) => {
      const { reader } = await openReaderPeek(page, input);
      await page.goBack();
      await expect(page.locator(".lb-overlay")).toHaveCount(0);
      await expect(reader).toBeVisible();
      await page.goForward();
      await nextFrame(page);
      // Forward reopens nothing: the reader stays, and still owns its keys.
      await expect(page.locator(".lb-overlay")).toHaveCount(0);
      await expect(reader).toBeVisible();
      await expect(page.locator(".reader.closing")).toHaveCount(0);
    });
  });
}

test("after Back then Forward, one Back closes one layer", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 844 });
  const { cell, reader } = await openReaderPeek(page, "mouse");
  await page.goBack();
  await expect(page.locator(".lb-overlay")).toHaveCount(0);
  await page.goForward();
  await nextFrame(page);
  await expect(reader).toBeVisible();
  await page.goBack();
  await expect(page.locator(".reader")).toHaveCount(0);
  await expect(cell).toBeVisible();
  await expect(page.locator(".lb-overlay")).toHaveCount(0);
});

// A reload with a Peek open comes back to the grid. The entry it lands on
// names no Overlay, and the first Back leaves the grid for the page before it
// rather than landing on the old session's grid entry.
for (const [width, input] of [
  [1280, "key"],
  [390, "touch"],
] as const) {
  test.describe(`at ${width}px by ${input}`, () => {
    test.use({
      viewport: { width, height: 844 },
      hasTouch: input === "touch",
    });

    test("a reload with an image Peek open leaves no Overlay entry behind", async ({
      page,
    }) => {
      await page.goto("/sema-mark.svg");
      const { cell } = await openGrid(page);
      if (input === "key") await page.keyboard.press("i");
      else
        await cell
          .getByRole("button", { name: "View images", exact: true })
          .tap();
      await expect(page.locator(".lb-overlay")).toBeVisible();
      await page.reload();
      await expect(cell).toBeVisible();
      await expect(page.locator(".lb-overlay")).toHaveCount(0);
      await expect
        .poll(() => page.evaluate(() => history.state?.sema ?? "none"))
        .toBe("none");
      await page.goBack();
      await expect(page).toHaveURL(/\/sema-mark\.svg$/);
    });
  });
}
