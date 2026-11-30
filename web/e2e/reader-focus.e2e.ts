import { clickCellTitle, openGrid } from "./grid-fixture";
import { pressToScroll } from "./key-scroll";
import { openReader } from "./reader";
import { settledScrollExtent } from "./scroll-extent";
import { expect, type Page, test } from "./test";

// Where focus goes as the reader opens and closes is App's: it opens the
// reader from the grid's Cursor and hands focus back to the grid, so these run
// through the App (#88, #90). The fixture has no grid to return to.

const body = Array.from(
  { length: 40 },
  (_, index) =>
    `<p>Paragraph ${index + 1} of an article long enough to page through by keyboard.</p>`,
).join("");

const scroller = (page: Page) => openReader(page).locator(".reader-scroll");
const scrollTop = (page: Page) =>
  scroller(page).evaluate((element) => element.scrollTop);
const focusedScroller = (page: Page) =>
  page.evaluate(() =>
    Boolean(
      document.activeElement?.matches(".reader:not(.closing) .reader-scroll"),
    ),
  );

test("opening the reader by Enter lets the keys page the article at once", async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await openGrid(page, "body", false, "M", { body });
  await page.keyboard.press("Enter");
  await expect(openReader(page).locator(".article-body")).toContainText(
    "Paragraph 40",
  );
  await expect.poll(() => focusedScroller(page)).toBe(true);
  await expect.poll(() => scrollTop(page)).toBe(0);

  await page.keyboard.press("Space");
  await expect.poll(() => scrollTop(page)).toBeGreaterThan(0);
  const extent = await settledScrollExtent(scroller(page));
  await pressToScroll(page, scroller(page), "End");
  await expect.poll(() => scrollTop(page)).toBe(extent);
  await pressToScroll(page, scroller(page), "Home");
  await expect.poll(() => scrollTop(page)).toBe(0);
  await pressToScroll(page, scroller(page), "ArrowDown");
  await expect.poll(() => scrollTop(page)).toBeGreaterThan(0);
  await page.keyboard.press("PageDown");
  // The reader's page step is most of the viewport, far past an arrow's.
  await expect.poll(() => scrollTop(page)).toBeGreaterThan(300);
});

test("opening the reader by click lets Space page the article", async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  // An image cell's title sits clear of its action row.
  const { cell } = await openGrid(page, "image", false, "M", { body });
  await clickCellTitle(cell);
  await expect(openReader(page).locator(".article-body")).toContainText(
    "Paragraph 40",
  );
  await expect.poll(() => focusedScroller(page)).toBe(true);
  await expect.poll(() => scrollTop(page)).toBe(0);
  await page.keyboard.press("Space");
  await expect.poll(() => scrollTop(page)).toBeGreaterThan(0);
});

test("closing the reader leaves focus and the Cursor on the last Item it showed", async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await openGrid(page, "body", false, "M", { second: "article", body });
  await page.keyboard.press("Enter");
  const title = openReader(page).locator(".article h1");
  await expect(title).toHaveText("Image article");
  await page.keyboard.press("j");
  await expect(title).toHaveText("Other article");
  await page.keyboard.press("Escape");
  await expect(page.locator(".reader")).toHaveCount(0);
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          document.activeElement
            ?.closest<HTMLElement>("[data-item-id]")
            ?.matches('[data-item-id="other"]') ?? false,
      ),
    )
    .toBe(true);
  // Enter opens the Item under the Cursor: the second, not the one the
  // reader opened on.
  await page.keyboard.press("Enter");
  await expect(title).toHaveText("Other article");
});
