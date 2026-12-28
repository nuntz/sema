import { phoneGridMaxWidth } from "../src/layout/justified";
import {
  answerPhoto,
  expectPhotosFailed,
  expectPhotosLoaded,
  expectSameGeometry,
  photoURL,
} from "./failed-photo";
import { stubGridAPI } from "./grid-header";
import { gridScrollbar, resizeGrid } from "./grid-resize";
import { expect, type Page, test } from "./test";

// A Video Item whose photo fails keeps its cell and its Play over the dark
// media surface, as any other failed photo does (#186): a rule of its own
// left the page's surface there, white in the light theme.
// `front-page.e2e.ts` covers image cells and Stories (#96), and
// `search-cells.e2e.ts` result and Similar cells.

const long =
  "with a title long enough to wrap onto a second and a third line of the cell";

const videoItem = (
  id: string,
  size: "S" | "M" | "L",
  score: number,
  extra: object = {},
) => ({
  item_id: id,
  feed_id: "review",
  feed_title: "Review",
  connector: "rss",
  url: `https://example.com/${id}`,
  title: `${id} ${long}`,
  summary: `Summary of ${id}`,
  summary_source: "feed",
  published_ts: "2026-09-07T21:00:00Z",
  fetched_ts: "2026-09-07T21:00:00Z",
  has_body: false,
  extract_quality: 0.8,
  media_url: photoURL,
  media_w: 320,
  media_h: 180,
  media_type: "video",
  video_id: "dQw4w9WgXcQ",
  score,
  size,
  read: false,
  signal: 0,
  hearted: false,
  ...extra,
});

// Read and Bury each lay a surface of their own on a cell.
const items = [
  videoItem("large", "L", 0.99),
  videoItem("medium", "M", 0.9),
  videoItem("read", "M", 0.89),
  videoItem("buried", "M", 0.88, { signal: -1 }),
  videoItem("buried-read", "M", 0.87, { signal: -1 }),
  videoItem("small", "S", 0.5),
];

const gridCells = (page: Page) => page.locator(".grid-row > .grid-cell");

/** Opens the videos on a grid `width` wide, less any scrollbar's width. */
async function openVideos(page: Page, width: number, theme: "light" | "dark") {
  const height = 2400;
  await page.setViewportSize({ width, height });
  await page.addInitScript(
    (theme) => localStorage.setItem("sema:theme", theme),
    theme,
  );
  await stubGridAPI(page, {
    feeds: () => [
      {
        feed_id: "review",
        title: "Review",
        url: "https://example.com/feed",
        connector: "rss",
        tags: [],
      },
    ],
    counts: () => ({ review: { all: items.length, unread: items.length } }),
    items: () => items,
  });
  await page.goto("/");
  await expect(gridCells(page)).toHaveCount(items.length);
  // Read under the pointer, since the Unread view asks for no Read Item.
  for (const id of ["read", "buried-read"]) {
    const cell = page.locator(`.grid-row > [data-item-id="${id}"]`);
    await cell.hover();
    await page.keyboard.press("m");
    await expect(cell).toHaveClass(/\bis-read\b/);
  }
  await page.evaluate(() => document.fonts.ready);
  await resizeGrid(page, width + (await gridScrollbar(page)), height);
  await expect(page.locator(".grid-scroll")).toHaveAttribute(
    "data-layout-width",
    String(width),
  );
}

for (const width of [320, phoneGridMaxWidth - 1, phoneGridMaxWidth, 1280])
  for (const theme of ["light", "dark"] as const)
    test(`a grid Video Item whose photo fails keeps its Play over the media surface on a ${width}px grid in ${theme}`, async ({
      page,
      context,
    }) => {
      const other = await context.newPage();
      await answerPhoto(other, "photo");
      await openVideos(other, width, theme);
      await expectPhotosLoaded(gridCells(other));

      await answerPhoto(page, "404");
      await openVideos(page, width, theme);
      await expectPhotosFailed(gridCells(page));
      await expectSameGeometry(gridCells(page), gridCells(other));
      // Hover lays its own surface on a cell, a Read one's included.
      for (const { item_id } of items) {
        const cell = page.locator(`.grid-row > [data-item-id="${item_id}"]`);
        await cell.hover();
        await expect
          .poll(() => cell.evaluate((el) => el.matches(":hover")))
          .toBe(true);
        await expectPhotosFailed(gridCells(page));
      }
    });
