import { phoneViewportMaxWidth, smallPhoneMaxWidth } from "../src/viewport";
import { stubGridAPI } from "./grid-header";
import { openReader } from "./reader";
import { expect, type Locator, type Page, test } from "./test";

// Search is an Overlay at every width while it is open: it owns the keyboard
// and Back (PRODUCT's Operating Context, #147 D1, #148). Before, from 431px
// up, arrows and j moved the hidden grid's Cursor, and Enter or r on a focused
// result acted on the grid's Cursor Item.

const feeds = [
  {
    feed_id: "review",
    title: "Review",
    url: "https://example.com/feed",
    connector: "rss",
    tags: [],
  },
];

const item = (id: string, title: string) => ({
  item_id: id,
  feed_id: "review",
  feed_title: "Review",
  connector: "rss",
  url: `https://example.com/${id}`,
  title,
  summary: `Summary of ${title}`,
  summary_source: "feed",
  published_ts: "2026-09-07T12:00:00Z",
  fetched_ts: "2026-09-07T12:00:00Z",
  has_body: false,
  extract_quality: 0.8,
  score: 0.5,
  size: "M",
  read: false,
  signal: 0,
  hearted: false,
});

const grid = Array.from({ length: 60 }, (_, index) =>
  item(`grid-${index}`, `Grid item ${index}`),
);
const results = Array.from({ length: 90 }, (_, index) =>
  item(`result-${index}`, `Result ${index}`),
);

/** The live grid of `grid`, with Search answering `results` and each Similar
 * request recorded in the returned list by its source Item ID. */
async function openSearchApp(page: Page) {
  const similar: string[] = [];
  await stubGridAPI(page, {
    feeds: () => feeds,
    counts: () => ({ review: { all: grid.length, unread: grid.length } }),
    items: () => grid,
    answer: async (_request, url, route) => {
      if (url.pathname === "/api/search") {
        await route.fulfill({
          json: {
            matches: { window: results, archive: [] },
            related: { window: [], archive: [] },
            semantic_available: true,
          },
        });
        return true;
      }
      const source = url.pathname.match(/^\/api\/items\/([^/]+)\/similar$/);
      if (source) {
        similar.push(decodeURIComponent(source[1]));
        await route.fulfill({ json: { items: [] } });
        return true;
      }
      return false;
    },
  });
  await page.goto("/");
  await expect(gridCell(page, "grid-0")).toBeVisible();
  // The Cursor moves off the first cell, so a Cursor that Search reset to the
  // top would show.
  await page.keyboard.press("j");
  await expect(gridCursor(page)).not.toHaveAttribute("data-item-id", "grid-0");
  const cursorID = await gridCursor(page).getAttribute("data-item-id");
  if (!cursorID) throw new Error("no grid Cursor");
  await expect(cellControl(page, cursorID)).toBeFocused();
  return { similar, cursorID };
}

const gridCell = (page: Page, id: string) =>
  page.locator(`.grid-scroll [data-item-id="${id}"]`);
const gridCursor = (page: Page) =>
  page.locator(".grid-scroll .grid-cell.focused");
/** The focusable part of a grid cell, where the Cursor's focus sits. */
const cellControl = (page: Page, id: string) =>
  gridCell(page, id).locator(".cell-main");
const result = (page: Page, id: string) =>
  page.locator(`.search-results [data-search-id="${id}"]`);
const searchInput = (page: Page) => page.locator(".search-field input");

/** Opens Search by its key and waits for every result. */
async function search(page: Page) {
  await page.keyboard.press("/");
  await expect(searchInput(page)).toBeFocused();
  await page.keyboard.type("topic");
  await expect(page.locator(".search-results [data-search-id]")).toHaveCount(
    results.length,
  );
}

/** Search has closed and focus is back on the grid's Cursor, unmoved. */
async function expectBackAtCursor(page: Page, cursorID: string) {
  await expect(page.locator(".search-results")).toHaveCount(0);
  await expect(cellControl(page, cursorID)).toBeFocused();
  await expect(gridCursor(page)).toHaveAttribute("data-item-id", cursorID);
  await expect(page.locator(".app-shell")).not.toHaveClass(/search-open/);
}

// Each side of the small-phone and phone edges, and a desktop.
const widths = [
  smallPhoneMaxWidth - 1,
  smallPhoneMaxWidth,
  phoneViewportMaxWidth - 1,
  phoneViewportMaxWidth,
  1280,
];

for (const width of widths) {
  test.describe(`at ${width}px`, () => {
    test.use({ viewport: { width, height: 800 } });

    test("ArrowDown and j move the result focus, and Enter opens that result", async ({
      page,
    }) => {
      const { cursorID } = await openSearchApp(page);
      await search(page);
      await page.keyboard.press("ArrowDown");
      await expect(result(page, "result-0")).toBeFocused();
      await page.keyboard.press("j");
      await expect(result(page, "result-1")).toBeFocused();
      await page.keyboard.press("ArrowDown");
      await expect(result(page, "result-2")).toBeFocused();
      await page.keyboard.press("k");
      await expect(result(page, "result-1")).toBeFocused();
      await expect(gridCursor(page)).toHaveAttribute("data-item-id", cursorID);
      await page.keyboard.press("Enter");
      await expect(openReader(page)).toBeVisible();
      await expect(openReader(page).locator("h1")).toHaveText("Result 1");
      await expect(gridCursor(page)).toHaveAttribute("data-item-id", cursorID);
    });

    test("r opens Similar for the focused result", async ({ page }) => {
      const { similar, cursorID } = await openSearchApp(page);
      await search(page);
      await page.keyboard.press("ArrowDown");
      await page.keyboard.press("j");
      await expect(result(page, "result-1")).toBeFocused();
      await page.keyboard.press("r");
      await expect(
        page.getByRole("dialog", { name: "Similar to Result 1" }),
      ).toBeVisible();
      await expect.poll(() => similar).toEqual(["result-1"]);
      await expect(gridCursor(page)).toHaveAttribute("data-item-id", cursorID);
    });

    for (const leave of ["Escape", "Back"] as const)
      for (const from of ["the input", "a result"] as const)
        test(`${leave} from ${from} clears Search and returns to the grid Cursor`, async ({
          page,
        }) => {
          const { cursorID } = await openSearchApp(page);
          await search(page);
          if (from === "a result") {
            await page.keyboard.press("ArrowDown");
            await expect(result(page, "result-0")).toBeFocused();
          }
          if (leave === "Escape") await page.keyboard.press("Escape");
          else await page.goBack();
          await expectBackAtCursor(page, cursorID);
          // Search opens again empty.
          await page.keyboard.press("/");
          await expect(searchInput(page)).toHaveValue("");
        });
  });
}

const scrollTop = (scroller: Locator) =>
  scroller.evaluate((element) => element.scrollTop);

// Back from a result's reader returns to the same place in the results, and
// leaving Search leaves the grid where it was (#147 D12, #148).
for (const { width, touch } of [
  { width: 390, touch: true },
  { width: 1280, touch: false },
]) {
  test.describe(`at ${width}px with ${touch ? "touch" : "a mouse"}`, () => {
    test.use({ viewport: { width, height: 800 }, hasTouch: touch });

    test("Back from a result's reader restores the results' scroll and focus", async ({
      page,
    }) => {
      await openSearchApp(page);
      await search(page);
      const scroller = page.locator(".search-results");
      await scroller.evaluate((element) => {
        element.scrollTop = 300;
      });
      await expect.poll(() => scrollTop(scroller)).toBe(300);
      // The first result whole in view at that scroll.
      const id = await scroller.evaluate((element) => {
        const top = element.getBoundingClientRect().top;
        return (
          [...element.querySelectorAll<HTMLElement>("[data-search-id]")].find(
            (cell) => cell.getBoundingClientRect().top >= top,
          )?.dataset.searchId ?? ""
        );
      });
      const opened = results.find((candidate) => candidate.item_id === id);
      if (!opened) throw new Error("no result in view");
      const main = result(page, id).locator(".cell-main");
      if (touch) await main.tap();
      else await main.click();
      await expect(openReader(page).locator("h1")).toHaveText(opened.title);
      await page.goBack();
      await expect(page.locator(".reader")).toHaveCount(0);
      await expect(result(page, id)).toBeFocused();
      await expect.poll(() => scrollTop(scroller)).toBe(300);
    });

    for (const leave of ["Escape", "Back"] as const)
      test(`${leave} from Search keeps the grid's scroll`, async ({ page }) => {
        const { cursorID } = await openSearchApp(page);
        const gridScroller = page.locator(".grid-scroll");
        await gridScroller.evaluate((element) => {
          element.scrollTop = 300;
        });
        await expect.poll(() => scrollTop(gridScroller)).toBe(300);
        await search(page);
        if (leave === "Escape") await page.keyboard.press("Escape");
        else await page.goBack();
        await expectBackAtCursor(page, cursorID);
        await expect.poll(() => scrollTop(gridScroller)).toBe(300);
      });
  });
}
