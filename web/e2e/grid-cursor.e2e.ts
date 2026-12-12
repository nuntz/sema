import {
  animationsFinished,
  animationTimeline,
  startedAnimations,
} from "./animations";
import { stubGridAPI } from "./grid-header";
import { expect, type Locator, type Page, test } from "./test";

// The Cursor's reveal follows the input behind it (#183): a key that moves
// the Cursor shows the action row, the tray, the Story badges giving way and
// the Peek at once, on the cell it reaches and the one it leaves, while a
// mouse hover fades them over 120ms. The Cursor shows the Peek, as hover
// does.

const published = "2026-09-07T20:00:00Z";
const item = (
  id: string,
  options: { photo?: boolean; size?: "S" | "M" | "L"; kept?: boolean } = {},
) => ({
  item_id: id,
  feed_id: "daily",
  feed_title: "Daily",
  connector: "rss",
  url: `https://example.com/${id}`,
  title: `${id} headline`,
  summary: `Summary of ${id}`,
  published_ts: published,
  fetched_ts: published,
  has_body: false,
  score: 0.5,
  size: options.size ?? "M",
  read: false,
  signal: 0,
  hearted: options.kept ?? false,
  why: { feed_title: "Daily" },
  ...(options.photo
    ? { media_url: "/sema-mark.svg", media_w: 1600, media_h: 1000 }
    : {}),
});

// Photo and text cells, a Kept cell whose marker gives way to the row, and
// an L Story with a photo, whose Source count gives way and whose Lead has
// its own Peek.
const items = [
  item("photo-a", { photo: true }),
  item("text-a"),
  item("photo-b", { photo: true, kept: true }),
  item("text-b", { kept: true }),
  item("photo-c", { photo: true }),
  item("text-c"),
];
const story = {
  story_id: "story-l",
  source_count: 2,
  order_key: 1,
  size: "L",
  items: [
    { ...item("story-lead", { photo: true, size: "L" }), story_id: "story-l" },
    { ...item("story-member"), feed_id: "wire", story_id: "story-l" },
  ],
};

async function openCursorGrid(page: Page, width: number) {
  await page.setViewportSize({ width, height: 1200 });
  await stubGridAPI(page, {
    feeds: () => [],
    counts: () => ({}),
    items: () => items,
    answer: async (request, url, route) => {
      if (request.method() !== "GET" || url.pathname !== "/api/stories")
        return false;
      await route.fulfill({ json: { stories: [story] } });
      return true;
    },
  });
  await page.goto("/");
  const grid = page.locator(".grid-scroll");
  await expect(grid.locator(".grid-row > .grid-cell")).toHaveCount(
    items.length + 1,
  );
  // Photos fade in as they load; that fade isn't the Cursor's.
  await expect
    .poll(() =>
      grid.evaluate((element) =>
        [...element.querySelectorAll<HTMLImageElement>(".grid-cell img")].every(
          (image) => image.complete && image.naturalWidth > 0,
        ),
      ),
    )
    .toBe(true);
  await animationsFinished(grid, { subtree: true });
  return grid;
}

/** The Cursor's cell, by its `data-item-id`: an Item ID, or `story:<id>` for
 * a Story, whose Lead or one of whose Headlines may hold the Cursor. */
const cursorID = (grid: Locator) =>
  grid.evaluate(
    (element) =>
      element
        .querySelector(".grid-cell.focused, .story-headline.focused")
        ?.closest<HTMLElement>(".grid-cell")?.dataset.itemId ?? "",
  );

/** Moves the Cursor by `key` and waits until the cell it reaches holds the
 * keyboard's focus, the last change the move makes. */
async function moveByKey(page: Page, grid: Locator, key: string) {
  const cursor = () =>
    grid.evaluate((element) => {
      const cursor = element.querySelector<HTMLElement>(
        ".grid-cell.focused, .story-headline.focused",
      );
      return {
        id: cursor?.dataset.focusId ?? cursor?.dataset.itemId ?? "",
        focused: cursor?.closest(".grid-cell")?.matches(":focus-within"),
      };
    });
  const before = (await cursor()).id;
  await page.keyboard.press(key);
  await expect
    .poll(async () => {
      const after = await cursor();
      return after.id !== before && after.focused;
    })
    .toBe(true);
  return cursorID(grid);
}

/** The cell `id` names, as `cursorID` gives it. */
const cellFor = (grid: Locator, id: string) =>
  grid.locator(`.grid-cell[data-item-id="${id}"]`);

/** Presses Tab from the cell's own control until `target` has focus, then
 * Shift+Tab from that control if Tab didn't reach it. */
async function tabToward(page: Page, cell: Locator, target: Locator) {
  const control = cell.locator(".story-lead, .cell-main").first();
  const focused = () =>
    target.evaluate((element) => element === document.activeElement);
  for (const key of ["Tab", "Shift+Tab"]) {
    await control.focus();
    for (let press = 0; press < 8 && !(await focused()); press += 1)
      await page.keyboard.press(key);
    if (await focused()) return;
  }
}

for (const width of [1280, 960]) {
  test.describe(`at ${width}px`, () => {
    test("a key moves the Cursor with nothing on any cell animating", async ({
      page,
    }) => {
      const grid = await openCursorGrid(page, width);
      // The mouse rests on a cell, then the keys take over.
      await grid.locator('[data-item-id="photo-a"] .cell-main').hover();
      await page.mouse.move(0, 0);
      await page.keyboard.press("Shift");
      // Its hover's fade out isn't the keys'.
      await animationsFinished(grid, { subtree: true });
      const hold = await animationTimeline(page);
      await hold(true);
      const visited = new Set<string>();
      // Row one holds the L Story, photo-a, text-a and photo-b; row two
      // text-b, photo-c and text-c, under the Story and photo-a. Both the
      // vim keys and the arrows move it.
      for (const key of [
        "l",
        "ArrowRight",
        "h",
        "ArrowLeft",
        "j",
        "j",
        "l",
        "h",
        "ArrowLeft",
        "k",
      ]) {
        const id = await moveByKey(page, grid, key);
        visited.add(id);
        const cell = cellFor(grid, id);
        // Held, a fade would still read its first frame.
        await expect(
          cell.locator(".signal-actions button:not([disabled])").first(),
        ).toHaveCSS("opacity", "1");
        await expect
          .poll(() =>
            startedAnimations(grid, {
              except: [".end-of-feed, .end-of-feed *"],
            }),
          )
          .toEqual([]);
      }
      // The walk reached every cell: photo, text, Kept and Story.
      expect([...visited].sort()).toEqual([
        "photo-a",
        "photo-b",
        "photo-c",
        "story:story-l",
        "text-a",
        "text-b",
        "text-c",
      ]);
      await hold(false);
    });

    test("a mouse hover fades the row in over 120ms, after keys too", async ({
      page,
    }) => {
      const grid = await openCursorGrid(page, width);
      const hold = await animationTimeline(page);
      const fades = (cell: Locator) =>
        expect
          .poll(() => startedAnimations(cell, { durations: true }))
          .toEqual(
            expect.arrayContaining([
              expect.stringMatching(
                /^transition:opacity on \.(boost|bury|heart|more)\b.* for 120ms$/,
              ),
            ]),
          );
      await hold(true);
      const first = grid.locator('[data-item-id="photo-b"]');
      await first.locator(".cell-main").hover();
      await expect(first).toHaveClass(/\bfocused\b/);
      await fades(first);
      await hold(false);
      await animationsFinished(grid, { subtree: true });

      // Keys move the Cursor, then the mouse takes it back.
      await page.mouse.move(0, 0);
      await moveByKey(page, grid, "ArrowLeft");
      await expect(grid.locator('[data-item-id="text-a"]')).toHaveClass(
        /\bfocused\b/,
      );
      await animationsFinished(grid, { subtree: true });
      await hold(true);
      const second = grid.locator('[data-item-id="text-c"]');
      await second.locator(".cell-main").hover();
      await expect(second).toHaveClass(/\bfocused\b/);
      await fades(second);
      await hold(false);
    });

    test("the Cursor's cell shows its Peek, visible and focusable", async ({
      page,
    }) => {
      const grid = await openCursorGrid(page, width);
      await page.mouse.move(0, 0);
      const peeks = new Set<string>();
      // From the L Story: photo-a, back to the Story, then along row one.
      for (const key of [
        "ArrowRight",
        "ArrowLeft",
        "ArrowRight",
        "ArrowRight",
        "ArrowRight",
      ]) {
        const id = await moveByKey(page, grid, key);
        const pill = cellFor(grid, id).locator(".peek-pill").first();
        if ((await pill.count()) === 0) continue;
        peeks.add(id);
        await expect(pill).toHaveCSS("opacity", "1");
        await expect(pill).toBeVisible();
        // A pointer reaches it, not the cell under it.
        await expect
          .poll(() =>
            pill.evaluate((element) => {
              const box = element.getBoundingClientRect();
              return element.contains(
                document.elementFromPoint(
                  box.left + box.width / 2,
                  box.top + box.height / 2,
                ),
              );
            }),
          )
          .toBe(true);
        // Tab or Shift+Tab reaches it from the Cursor's control, and it
        // stays shown with focus.
        await tabToward(page, cellFor(grid, id), pill);
        await expect(pill).toBeFocused();
        await expect(pill).toHaveCSS("opacity", "1");
        // Back to the Cursor's own control for the next move.
        await cellFor(grid, id)
          .locator(".story-lead, .cell-main")
          .first()
          .focus();
      }
      expect([...peeks].sort()).toEqual([
        "photo-a",
        "photo-b",
        "story:story-l",
      ]);
    });
  });
}
