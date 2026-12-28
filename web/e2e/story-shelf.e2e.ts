import { phoneGridMaxWidth } from "../src/layout/justified";
import {
  animationsFinished,
  animationTimeline,
  startedAnimations,
} from "./animations";
import { screenshotPixels } from "./contrast";
import { stubGridAPI } from "./grid-header";
import { gridScrollbar, resizeGrid } from "./grid-resize";
import { openReader } from "./reader";
import { expect, type Locator, type Page, test } from "./test";

// A desktop L Story's "+N more" opens a shelf under its row for the Headlines
// its cell doesn't show, and the cells beside it keep their size (#241). The
// layout's arithmetic is in justified.test.ts and navigation.test.ts; these
// read what the App renders from it.

const published = "2026-09-07T20:00:00Z";
const item = (id: string, size: "S" | "M" | "L", ratio = 1.6) => ({
  item_id: id,
  feed_id: `feed-${id}`,
  feed_title: `Feed ${id}`,
  connector: "rss",
  url: `https://example.com/${id}`,
  title: `${id} is a headline of its own`,
  summary: "",
  published_ts: published,
  fetched_ts: published,
  has_body: false,
  score: 0.5,
  size,
  read: false,
  signal: 0,
  hearted: false,
  media_url: "/sema-mark.svg",
  media_w: 800 * ratio,
  media_h: 800,
});

/** An L Story whose cell shows its first Headline, `<id>-1`. */
const story = (id: string, headlines: number, ratio = 1.6) => ({
  story_id: id,
  source_count: headlines + 1,
  order_key: 1,
  size: "L",
  items: [
    { ...item(`${id}-lead`, "L", ratio), story_id: id },
    ...Array.from({ length: headlines }, (_, index) => ({
      ...item(`${id}-${index + 1}`, "S"),
      story_id: id,
      title:
        index % 5 === 4
          ? `${id}-lead is a headline of its own`
          : `Coverage ${index + 1} takes its own angle on what happened and what comes next`,
    })),
  ],
});

type Entry = ReturnType<typeof item> | ReturnType<typeof story>;

/** Opens the Front Page on `entries` in that order. */
async function openEntries(
  page: Page,
  entries: Entry[],
  {
    width = 1440,
    height = 1000,
    theme = "dark",
  }: { width?: number; height?: number; theme?: "dark" | "light" } = {},
) {
  await page.setViewportSize({ width, height });
  await page.addInitScript(
    (theme) => localStorage.setItem("sema:theme", theme),
    theme,
  );
  const ranked = entries.map((entry, index) => {
    const rank = 1 - index / 100;
    return "story_id" in entry
      ? { ...entry, order_key: rank }
      : { ...entry, score: rank };
  });
  const reads: { ids: string[]; path: string }[] = [];
  await stubGridAPI(page, {
    feeds: () => [],
    counts: () => ({}),
    items: () => ranked.filter((entry) => !("story_id" in entry)),
    answer: async (request, url, route) => {
      if (request.method() !== "GET") {
        const body = request.postData();
        reads.push({
          path: url.pathname,
          ids: body ? (JSON.parse(body).ids ?? []) : [],
        });
        return false;
      }
      if (url.pathname !== "/api/stories") return false;
      await route.fulfill({
        json: { stories: ranked.filter((entry) => "story_id" in entry) },
      });
      return true;
    },
  });
  await page.goto("/");
  await expect(page.locator(".story-card").first()).toBeVisible();
  // Every Lead is measured, so no row is still to grow.
  await gridScrollbar(page);
  await page.evaluate(() => document.fonts.ready);
  return { grid: page.locator(".grid-scroll"), reads };
}

const cellOf = (page: Page, id: string) =>
  page.locator(`[data-story-id="${id}"]`);
const more = (page: Page, id: string) =>
  cellOf(page, id).getByRole("button", { name: /^\+\d+ more$/ });
const less = (page: Page, id: string) =>
  cellOf(page, id).getByRole("button", { name: "Show less" });
const shelf = (page: Page) => page.locator(".shelf");
const shelfHeadlines = (page: Page) => shelf(page).locator(".story-headline");
const headline = (page: Page, id: string) =>
  page.locator(`.story-headline[data-focus-id="${id}"]`);

/** Rests the mouse on the header, so no cell that moves under it takes the
 * Cursor by hover. */
const parkMouse = (page: Page) => page.mouse.move(700, 5);

/** The Item or Story the Cursor is on. */
const cursor = (page: Page) =>
  page
    .locator(".story-headline.focused, .grid-cell.focused")
    .evaluateAll((marked) =>
      marked.map(
        (element) =>
          (element as HTMLElement).dataset.focusId ??
          (element as HTMLElement).dataset.itemId,
      ),
    );

const singles = (prefix: string, count: number, size: "S" | "M" | "L") =>
  Array.from({ length: count }, (_, index) => item(`${prefix}-${index}`, size));

// `beside` matches only the cells the band lays out beside the Story, so a
// fixture that stopped giving its band would fail.
const bands: Record<
  string,
  { beside: string; count: number; entries: Entry[] }
> = {
  "a plain row": {
    beside: ".hero-cell",
    count: 2,
    entries: [
      item("left", "L"),
      story("big", 20),
      item("right", "L"),
      ...singles("below", 3, "L"),
    ],
  },
  "a tall band": {
    beside: ".size-m:not(.sub-cell, .compact-cell)",
    count: 3,
    entries: [
      story("big", 20),
      ...singles("beside", 3, "M"),
      ...singles("below", 3, "L"),
    ],
  },
  "a mosaic": {
    beside: ".sub-cell",
    count: 5,
    entries: [
      story("big", 20, 1),
      ...singles("beside", 5, "M"),
      ...singles("below", 10, "S"),
    ],
  },
};

for (const width of [1440, 1024])
  for (const [name, { entries, beside, count }] of Object.entries(bands))
    test(`opening a shelf keeps every cell of ${name} as it was at ${width}px`, async ({
      page,
    }) => {
      await openEntries(page, entries, { width });
      // Each cell's box, and its photo's, from the row's own corner, which
      // together fix the crop.
      const cells = () =>
        page
          .locator(".grid-row")
          .filter({ has: cellOf(page, "big") })
          .evaluate((row) => {
            const from = row.getBoundingClientRect();
            const box = (element: Element) => {
              const rect = element.getBoundingClientRect();
              return [
                rect.left - from.left,
                rect.top - from.top,
                rect.width,
                rect.height,
              ].map((value) => Math.round(value * 10) / 10);
            };
            return [...row.querySelectorAll(".grid-cell")].map((cell) => ({
              id: (cell as HTMLElement).dataset.itemId,
              cell: box(cell),
              photo: [...cell.querySelectorAll("img")].map(box),
              headlines: cell.querySelectorAll(".story-headline").length,
            }));
          });
      await expect(
        page
          .locator(".grid-row")
          .filter({ has: cellOf(page, "big") })
          .locator(`.grid-cell${beside}`),
      ).toHaveCount(count);
      const closed = await cells();
      expect(closed).toHaveLength(count + 1);
      const below = page.locator('[data-item-id="below-0"]');
      const top = () =>
        below.evaluate((cell) => cell.getBoundingClientRect().top);
      const closedTop = await top();

      await more(page, "big").click();
      const columns = width === 1440 ? 4 : 3;
      const lines = width === 1440 ? 5 : 7;
      await expect(shelfHeadlines(page)).toHaveCount(19);
      await expect.poll(cells).toEqual(closed);
      // Only the rows below move: by the gap, the lines and the outline.
      await expect
        .poll(async () => Math.round((await top()) - closedTop))
        .toBe(10 + lines * 72 + 1);
      // Story order, left to right and then line by line, 72px a line, under
      // every cell of the band and as wide as the grid's content.
      await animationsFinished(shelf(page));
      await expect
        .poll(() =>
          shelf(page).evaluate((panel) => {
            const row = panel.closest(".grid-row") as HTMLElement;
            const from = panel.getBoundingClientRect();
            const strips = [...panel.querySelectorAll(".story-headline")].map(
              (strip) => ({
                id: (strip as HTMLElement).dataset.focusId,
                box: strip.getBoundingClientRect(),
              }),
            );
            const reading = [...strips].sort(
              (a, b) =>
                Math.round(a.box.top - b.box.top) || a.box.left - b.box.left,
            );
            return {
              order: reading.map(({ id }) => id),
              heights: [
                ...new Set(strips.map(({ box }) => Math.round(box.height))),
              ],
              columns: new Set(strips.map(({ box }) => Math.round(box.left)))
                .size,
              gap: Math.round(
                from.top -
                  Math.max(
                    ...[...row.querySelectorAll(".grid-cell")].map(
                      (cell) => cell.getBoundingClientRect().bottom,
                    ),
                  ),
              ),
              fullWidth:
                Math.abs(from.width - row.getBoundingClientRect().width) < 0.5,
            };
          }),
        )
        .toEqual({
          order: Array.from({ length: 19 }, (_, index) => `big-${index + 2}`),
          heights: [72],
          columns,
          gap: 10,
          fullWidth: true,
        });

      await less(page, "big").click();
      await expect(shelf(page)).toHaveCount(0);
      await expect.poll(cells).toEqual(closed);
      await expect
        .poll(async () => Math.round(await top()))
        .toBe(Math.round(closedTop));
    });

for (const theme of ["dark", "light"] as const)
  for (const place of ["first", "middle", "last"] as const)
    test(`the shelf and the ${place} cell share one outline on ${theme}`, async ({
      page,
    }) => {
      const beside = singles("beside", 2, "L");
      beside.splice(
        { first: 0, middle: 1, last: 2 }[place],
        0,
        story("big", 20) as never,
      );
      await openEntries(page, [...beside, ...singles("below", 3, "L")], {
        theme,
      });
      await more(page, "big").click();
      await parkMouse(page);
      await animationsFinished(page.locator("html"), { subtree: true });
      const geometry = await page.evaluate(() => {
        const rect = (selector: string) => {
          const { left, right, top, bottom } = (
            document.querySelector(selector) as Element
          ).getBoundingClientRect();
          return { left, right, top, bottom };
        };
        const probe = document.createElement("i");
        probe.style.color = "var(--border-control)";
        probe.style.backgroundColor = "var(--surface-raised)";
        document.querySelector(".grid-scroll")?.append(probe);
        const style = getComputedStyle(probe);
        const colors = {
          outline: style.color.match(/\d+/g)?.map(Number) ?? [],
          surface: style.backgroundColor.match(/\d+/g)?.map(Number) ?? [],
        };
        probe.remove();
        return {
          cell: rect('[data-story-id="big"]'),
          shelf: rect(".shelf"),
          colors,
        };
      });
      const png = await page.screenshot();
      const [pixels] = await screenshotPixels(page, png);
      const { cell, shelf: panel, colors } = geometry;
      const at = (x: number, y: number) => {
        const start = (Math.round(y) * 1440 + Math.round(x)) * 4;
        return [...pixels.slice(start, start + 3)];
      };
      const is = (color: number[], x: number, y: number) =>
        at(x, y).every(
          (channel, index) => Math.abs(channel - color[index]) < 3,
        );
      /** The points between two on a straight line where `color` breaks. */
      const breaks = (
        color: number[],
        [x1, y1]: [number, number],
        [x2, y2]: [number, number],
      ) => {
        const steps = Math.round(
          Math.max(Math.abs(x2 - x1), Math.abs(y2 - y1)),
        );
        const broken: string[] = [];
        for (let step = 0; step <= steps; step++) {
          const x = x1 + ((x2 - x1) * step) / (steps || 1);
          const y = y1 + ((y2 - y1) * step) / (steps || 1);
          if (!is(color, x, y))
            broken.push(`${Math.round(x)},${Math.round(y)}: ${at(x, y)}`);
        }
        return broken;
      };
      const left = Math.round(cell.left);
      const right = Math.round(cell.right) - 1;
      const shelfTop = Math.round(panel.top);
      const shelfBottom = Math.round(panel.bottom) - 1;
      const atStart = place === "first";
      const atEnd = place === "last";
      const top = Math.round(cell.top);
      // Down each side of the cell, on through the gap; past a concave corner
      // into the shelf's top edge, or straight down the shelf's own side.
      expect(
        breaks(
          colors.outline,
          [left, top + 12],
          [left, atStart ? shelfBottom - 12 : shelfTop - 9],
        ),
      ).toEqual([]);
      expect(
        breaks(
          colors.outline,
          [right, top + 12],
          [right, atEnd ? shelfBottom - 12 : shelfTop - 9],
        ),
      ).toEqual([]);
      if (!atStart) {
        expect(
          breaks(
            colors.outline,
            [panel.left + 12, shelfTop],
            [left - 10, shelfTop],
          ),
        ).toEqual([]);
        // Concave: the corner between the cell and the edge is filled in, and
        // clear beyond its curve.
        expect(at(left - 1, shelfTop - 1)).toEqual(colors.surface);
        expect(at(left - 8, shelfTop - 8)).not.toEqual(colors.surface);
      }
      if (!atEnd) {
        expect(
          breaks(
            colors.outline,
            [right + 10, shelfTop],
            [panel.right - 12, shelfTop],
          ),
        ).toEqual([]);
        expect(at(right + 1, shelfTop - 1)).toEqual(colors.surface);
        expect(at(right + 8, shelfTop - 8)).not.toEqual(colors.surface);
      }
      // No line crosses the shape where the cell's bottom edge and the
      // shelf's top edge would.
      for (const x of [left + 1, left + 6, right - 6, right - 1])
        expect(
          breaks(
            colors.surface,
            [x, Math.round(cell.bottom) - 8],
            [x, shelfTop + 6],
          ),
        ).toEqual([]);
    });

// A Read Story fades in the Unread view, and a Buried one takes its own
// surface; the shelf wears what its cell does, and the outline stays neutral.
const states = {
  Boosted: { signal: 1, read: false },
  Buried: { signal: -1, read: false },
  Read: { signal: 0, read: true },
  "Buried and Read": { signal: -1, read: true },
};
for (const theme of ["dark", "light"] as const)
  for (const [state, { signal, read }] of Object.entries(states))
    test(`a ${state} Story's shelf looks like its cell in ${theme}`, async ({
      page,
    }) => {
      const big = story("big", 20);
      await openEntries(
        page,
        [
          item("left", "L"),
          {
            ...big,
            items: big.items.map((member, index) => ({
              ...member,
              read,
              signal: index ? 0 : signal,
            })),
          },
          item("right", "L"),
        ],
        { theme },
      );
      await more(page, "big").click();
      await expect(shelfHeadlines(page)).toHaveCount(19);
      await expect(cellOf(page, "big")).toHaveAttribute(
        "data-signal",
        `${signal}`,
      );
      await expect(cellOf(page, "big")).toHaveClass(
        read ? /\bis-read\b/ : /^(?!.*\bis-read\b)/,
      );
      await parkMouse(page);
      await animationsFinished(page.locator("html"), { subtree: true });
      const { cell, panel, strip } = await page.evaluate(() => {
        const rect = (selector: string) => {
          const { left, top, bottom } = (
            document.querySelector(selector) as Element
          ).getBoundingClientRect();
          return { left, top, bottom };
        };
        return {
          cell: rect('[data-story-id="big"]'),
          panel: rect(".shelf"),
          strip: rect('[data-focus-id="big-1"]'),
        };
      });
      const [pixels] = await screenshotPixels(page, await page.screenshot());
      const at = (x: number, y: number) => {
        const start = (Math.round(y) * 1440 + Math.round(x)) * 4;
        return [...pixels.slice(start, start + 3)];
      };
      /** How far apart the furthest channel of any two of them is. */
      const spread = (colors: number[][]) =>
        Math.max(
          ...[0, 1, 2].map((channel) => {
            const values = colors.map((color) => color[channel]);
            return Math.max(...values) - Math.min(...values);
          }),
        );
      const inside = Math.round(cell.left) + 5;
      const surfaces = {
        strip: at(inside, strip.bottom - 6),
        footer: at(inside, cell.bottom - 6),
        gap: at(inside, panel.top - 5),
        shelf: at(inside, panel.top + 60),
      };
      expect(
        spread(Object.values(surfaces)),
        JSON.stringify(surfaces),
      ).toBeLessThan(3);
      const outline = {
        cell: at(Math.round(cell.left), cell.bottom - 40),
        shelf: at(panel.left, panel.top + 100),
        bottom: at(200, Math.round(panel.bottom) - 1),
      };
      expect(
        spread(Object.values(outline)),
        JSON.stringify(outline),
      ).toBeLessThan(3);
      // A title's ink, and how far what holds it fades it.
      const ink = (id: string) =>
        headline(page, id)
          .locator(".story-related-title")
          .evaluate((title) => {
            let opacity = 1;
            for (let at: Element | null = title; at; at = at.parentElement)
              opacity *= Number(getComputedStyle(at).opacity);
            return `${getComputedStyle(title).color} at ${opacity.toFixed(2)}`;
          });
      expect(await ink("big-2")).toBe(await ink("big-1"));
    });

test("a shelf's +N more adds the rest underneath, and a key goes to the first of them", async ({
  page,
}) => {
  // 40 Headlines, one in the cell: 39 over 8 lines of 4, so six show.
  await openEntries(page, [
    item("left", "L"),
    story("big", 40),
    item("right", "L"),
  ]);
  const places = () =>
    shelfHeadlines(page).evaluateAll((strips) =>
      Object.fromEntries(
        strips.map((strip) => {
          const { left, top, width } = strip.getBoundingClientRect();
          return [
            (strip as HTMLElement).dataset.focusId,
            [left, top, width].map(Math.round),
          ];
        }),
      ),
    );
  const rest = shelf(page).getByRole("button", { name: "+16 more" });
  for (const input of ["pointer", "key"] as const) {
    await more(page, "big").click();
    await expect(shelfHeadlines(page)).toHaveCount(23);
    await animationsFinished(shelf(page));
    await rest.scrollIntoViewIfNeeded();
    const capped = await places();
    if (input === "pointer") await rest.click();
    else await rest.press("Enter");
    await expect(shelfHeadlines(page)).toHaveCount(39);
    await expect(rest).toHaveCount(0);
    await expect.poll(places).toMatchObject(capped);
    if (input === "key") {
      await expect(headline(page, "big-25")).toBeFocused();
      await expect.poll(() => cursor(page)).toEqual(["big-25"]);
    }
    // Opened again, the shelf is capped again.
    await less(page, "big").click();
    await expect(shelf(page)).toHaveCount(0);
  }
});

test("a lone Headline left over shows in its cell, and +1 more never appears", async ({
  page,
}) => {
  await openEntries(page, [
    story("two", 2),
    story("three", 3),
    story("one", 1),
    ...singles("below", 3, "L"),
  ]);
  await expect(cellOf(page, "two").locator(".story-headline")).toHaveCount(2);
  await expect(cellOf(page, "two").locator(".story-more")).toHaveCount(0);
  await expect(cellOf(page, "one").locator(".story-headline")).toHaveCount(1);
  await expect(more(page, "three")).toHaveText("+2 more");
  await expect(page.getByRole("button", { name: "+1 more" })).toHaveCount(0);
  // The strip that took the footer's place shows whole, inside its cell.
  await expect
    .poll(() =>
      cellOf(page, "two").evaluate((cell) => {
        const last = [...cell.querySelectorAll(".story-headline")].at(-1);
        return (
          cell.getBoundingClientRect().bottom -
          (last?.getBoundingClientRect().bottom ?? 0)
        );
      }),
    )
    .toBeCloseTo(1, 0);
});

test("opening a second shelf closes the first and keeps the pressed cell in place", async ({
  page,
}) => {
  const { grid } = await openEntries(
    page,
    [
      ...singles("above", 3, "L"),
      item("left", "L"),
      story("first", 20),
      item("right", "L"),
      item("low", "L"),
      story("second", 12),
      item("last", "L"),
      ...singles("below", 6, "L"),
    ],
    { height: 900 },
  );
  await more(page, "first").click();
  await expect(shelfHeadlines(page)).toHaveCount(19);
  await animationsFinished(shelf(page));
  await more(page, "second").scrollIntoViewIfNeeded();
  // Off the scroll's end, so the grid has room to give the height back.
  await expect
    .poll(() => grid.evaluate((element) => element.scrollTop))
    .toBeGreaterThan(371);
  const top = () =>
    cellOf(page, "second").evaluate((cell) =>
      Math.round(cell.getBoundingClientRect().top),
    );
  const before = await top();
  await more(page, "second").click();
  await expect(shelf(page)).toHaveCount(1);
  await expect(shelf(page)).toHaveAccessibleName(/second-lead/);
  await expect(shelfHeadlines(page).first()).toHaveAttribute(
    "data-focus-id",
    "second-2",
  );
  await expect.poll(top).toBe(before);
  await expect(more(page, "first")).toHaveText("+19 more");
  // Its rows stay mounted through the scroll: the button keeps the focus.
  await expect(less(page, "second")).toBeFocused();
});

test("a shelf fades in and drops for a pointer, and stays put for a key, reduced motion and every close", async ({
  page,
}) => {
  await openEntries(page, [
    item("left", "L"),
    story("big", 20),
    item("right", "L"),
  ]);
  // Unread dots mount with the strips.
  await page.getByRole("switch", { name: "Unread", exact: true }).uncheck();
  await expect(more(page, "big")).toBeVisible();
  const row = page.locator(".grid-row").filter({ has: cellOf(page, "big") });
  const hold = await animationTimeline(page);
  const started = () =>
    startedAnimations(row, { durations: true, frames: "transform" });

  await cellOf(page, "big").hover();
  await more(page, "big").hover();
  await animationsFinished(row, { subtree: true });
  await hold(true);
  await page.mouse.down();
  await page.mouse.up();
  await expect(shelfHeadlines(page)).toHaveCount(19);
  await expect(shelf(page).locator(".unread-dot")).toHaveCount(19);
  await expect
    .poll(started)
    .toEqual([
      "shelf-in on .shelf.enters for 180ms transform translateY(-6px) → none",
    ]);
  await expect(shelf(page)).toHaveCSS("opacity", "0");
  await hold(false);
  await animationsFinished(row, { subtree: true });

  // The press left the focus on the button, so a key closes it.
  await parkMouse(page);
  await animationsFinished(row, { subtree: true });
  await hold(true);
  await page.keyboard.press("Enter");
  await expect(shelf(page)).toHaveCount(0);
  await expect.poll(started).toEqual([]);
  await hold(false);

  // A key opens it, Enter on the button included, and a pointer closes it.
  await more(page, "big").focus();
  await animationsFinished(row, { subtree: true });
  await hold(true);
  await page.keyboard.press("Enter");
  await expect(shelfHeadlines(page)).toHaveCount(19);
  await expect.poll(started).toEqual([]);
  await expect(shelf(page)).toHaveCSS("opacity", "1");
  await expect(less(page, "big")).toBeFocused();
  await hold(false);
  await cellOf(page, "big").hover();
  await less(page, "big").hover();
  await animationsFinished(row, { subtree: true });
  await hold(true);
  await page.mouse.down();
  await page.mouse.up();
  await expect(shelf(page)).toHaveCount(0);
  await expect.poll(started).toEqual([]);
  await hold(false);

  // Held, so an animation the reduced floor only shortens stays listed.
  await page.emulateMedia({ reducedMotion: "reduce" });
  await more(page, "big").hover();
  await animationsFinished(row, { subtree: true });
  await hold(true);
  await page.mouse.down();
  await page.mouse.up();
  await expect(shelfHeadlines(page)).toHaveCount(19);
  await expect
    .poll(() => startedAnimations(shelf(page), { undeclared: false }))
    .toEqual([]);
  await hold(false);
});

test("the Cursor walks into the shelf by position, and closing the shelf returns it to the Story", async ({
  page,
}) => {
  await openEntries(page, [
    item("left", "L"),
    story("big", 20),
    item("right", "L"),
    ...singles("below", 3, "L"),
  ]);
  await more(page, "big").press("Enter");
  await expect(shelfHeadlines(page)).toHaveCount(19);
  await headline(page, "big-1").focus();
  const move = async (key: string, id: string | RegExp) => {
    await page.keyboard.press(key);
    await expect
      .poll(async () => (await cursor(page)).join())
      .toMatch(typeof id === "string" ? new RegExp(`^${id}$`) : id);
  };
  // Four columns: the middle cell sits over the second and third.
  await move("j", /^big-[34]$/);
  await page.keyboard.press("h");
  await page.keyboard.press("ArrowLeft");
  await expect.poll(() => cursor(page)).toEqual(["big-2"]);
  await expect(headline(page, "big-2")).toBeFocused();
  await move("l", "big-3");
  await move("ArrowDown", "big-7");
  // The outline sits inside the strip, clear of the shelf's clipped edge.
  await expect(headline(page, "big-7")).toHaveCSS("outline-style", "solid");
  await expect(headline(page, "big-7")).toHaveCSS("outline-offset", "-3px");
  await move("k", "big-3");
  await move("k", "big-1");
  for (const id of [
    /^big-[34]$/,
    /^big-[78]$/,
    /^big-1[12]$/,
    /^big-1[56]$/,
    /^big-(19|20)$/,
  ])
    await move("j", id);
  await move("j", /^below-/);
  await move("k", /^big-/);

  // Hover moves the Cursor in the shelf, as on the cell's own Headlines.
  await headline(page, "big-9").hover();
  await expect.poll(() => cursor(page)).toEqual(["big-9"]);
  await parkMouse(page);
  await less(page, "big").press("Enter");
  await expect(shelf(page)).toHaveCount(0);
  await expect.poll(() => cursor(page)).toEqual(["story:big"]);
});

test("a key's late focus leaves the Cursor where the next key put it", async ({
  page,
}) => {
  await openEntries(page, [
    item("left", "L"),
    story("big", 20),
    item("right", "L"),
  ]);
  await more(page, "big").press("Enter");
  await expect(shelfHeadlines(page)).toHaveCount(19);
  await headline(page, "big-1").focus();
  await expect.poll(() => cursor(page)).toEqual(["big-1"]);
  // Both keys land before the frame in which the first focuses its Headline,
  // as on a busy page. Home queues no focus of its own to hide that one (#243).
  const marks = await page.evaluate(async () => {
    const mark = () => {
      const marked = document.querySelector<HTMLElement>(
        ".story-headline.focused, .grid-cell.focused",
      );
      return marked?.dataset.focusId ?? marked?.dataset.itemId;
    };
    const press = (key: string) => {
      document.activeElement?.dispatchEvent(
        new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }),
      );
      return mark();
    };
    const pressed = [press("j"), press("Home")];
    // Frames run in the order they were asked for, so the late focus is past.
    await new Promise(requestAnimationFrame);
    return [...pressed, mark()];
  });
  expect(marks[0]).toMatch(/^big-[34]$/);
  expect(marks.slice(1)).toEqual(["left", "left"]);
  await expect(page.locator(".grid-scroll")).toBeFocused();
  await page.keyboard.press("l");
  await expect.poll(() => cursor(page)).toEqual(["right"]);
});

test("the reader walks every Headline, and one behind the cap returns to the Story's cell", async ({
  page,
}) => {
  const { reads } = await openEntries(page, [
    item("left", "L"),
    story("big", 40),
    item("right", "L"),
  ]);
  await more(page, "big").click();
  await expect(shelfHeadlines(page)).toHaveCount(23);
  await animationsFinished(shelf(page));
  // big-24 is the last before the shelf's "+16 more".
  await headline(page, "big-24").click();
  const reader = openReader(page);
  await expect(reader).toContainText("Coverage 24 takes");
  await parkMouse(page);
  // Opening a Headline marks that Member read, and no other.
  await expect
    .poll(() => reads.filter(({ path }) => /read|open/.test(path)))
    .toHaveLength(1);
  expect(reads.flatMap(({ ids, path }) => [path, ...ids]).join()).not.toMatch(
    /big-(lead|2[0-35-9])/,
  );
  await page.keyboard.press("j");
  await expect(reader).toContainText("big-lead is a headline");
  await page.keyboard.press("j");
  await expect(reader).toContainText("Coverage 26 takes");
  await page.keyboard.press("Escape");
  await expect(openReader(page)).toHaveCount(0);
  await expect(cellOf(page, "big").locator(".story-lead")).toBeFocused();
  await expect.poll(() => cursor(page)).toEqual(["story:big"]);

  // One the shelf shows returns to its own place there.
  await headline(page, "big-6").click();
  await expect(openReader(page)).toContainText("Coverage 6 takes");
  await parkMouse(page);
  await page.keyboard.press("Escape");
  await expect(headline(page, "big-6")).toBeFocused();
});

test("a resize that caps the shelf takes a Cursor behind the cap to the Story", async ({
  page,
}) => {
  await openEntries(page, [
    item("left", "L"),
    story("big", 30),
    item("right", "L"),
  ]);
  await more(page, "big").click();
  await expect(shelfHeadlines(page)).toHaveCount(29);
  await parkMouse(page);
  await headline(page, "big-28").focus();
  await expect.poll(() => cursor(page)).toEqual(["big-28"]);
  // Three columns take 29 Headlines past eight lines.
  await resizeGrid(page, 1024, 1000);
  await expect(shelfHeadlines(page)).toHaveCount(17);
  await expect.poll(() => cursor(page)).toEqual(["story:big"]);
});

test("a phone grid opens a Story in its own cell, several at once", async ({
  page,
}) => {
  await openEntries(page, [story("one", 2), story("two", 4)], { width: 390 });
  const strips = (locator: Locator) => locator.locator(".story-headline");
  await cellOf(page, "one").getByRole("button", { name: "+1 more" }).click();
  await expect(strips(cellOf(page, "one"))).toHaveCount(2);
  await more(page, "two").click();
  await expect(strips(cellOf(page, "two"))).toHaveCount(4);
  await expect(strips(cellOf(page, "one"))).toHaveCount(2);
  await expect(shelf(page)).toHaveCount(0);

  // Over the phone edge the Story expanded last has the one shelf.
  await resizeGrid(page, 1440, 1000);
  await expect(shelf(page)).toHaveCount(1);
  await expect(less(page, "two")).toBeVisible();
});

test("the shelf starts at the phone grid's edge, in its two narrowest columns", async ({
  page,
}) => {
  const { grid } = await openEntries(
    page,
    [story("big", 20), ...singles("below", 4, "L")],
    {
      width: phoneGridMaxWidth - 1,
    },
  );
  await more(page, "big").click();
  await expect(cellOf(page, "big").locator(".story-headline")).toHaveCount(20);
  await expect(shelf(page)).toHaveCount(0);
  await less(page, "big").click();
  // The tall phone cell scrolled the grid to reach its button.
  await grid.evaluate((element) => element.scrollTo(0, 0));

  await resizeGrid(page, phoneGridMaxWidth, 1000);
  await expect(more(page, "big")).toBeVisible();
  const height = () =>
    cellOf(page, "big").evaluate((cell) => cell.getBoundingClientRect().height);
  const closed = await height();
  await more(page, "big").click();
  // 19 Headlines pass eight lines of two, so six lines show, the last place
  // their "+N more".
  await expect(shelfHeadlines(page)).toHaveCount(11);
  await expect(
    shelf(page).getByRole("button", { name: "+8 more" }),
  ).toBeVisible();
  await expect.poll(height).toBe(closed);
  await expect
    .poll(() =>
      shelfHeadlines(page).evaluateAll((strips) => {
        const { left, right } = (
          strips[0].closest(".shelf") as Element
        ).getBoundingClientRect();
        return {
          columns: new Set(
            strips.map((strip) => strip.getBoundingClientRect().left),
          ).size,
          narrow: strips.some(
            (strip) => strip.getBoundingClientRect().width < 300,
          ),
          cut: strips.some((strip) => strip.scrollWidth > strip.clientWidth),
          inGrid: left >= 0 && right <= window.innerWidth,
        };
      }),
    )
    .toEqual({ columns: 2, narrow: false, cut: false, inGrid: true });
});

test("a cell a key scrolls under the resting mouse doesn't take the Cursor, until the mouse moves", async ({
  page,
}) => {
  const { grid } = await openEntries(page, [
    item("left", "L"),
    item("right", "L"),
    story("big", 40),
    ...singles("below", 3, "L"),
  ]);
  await more(page, "big").click();
  await expect(shelfHeadlines(page)).toHaveCount(23);
  const mouse = await less(page, "big").boundingBox();
  if (!mouse) throw new Error("the button isn't laid out");
  // Down to the row under the shelf. The key that reaches it scrolls the shelf
  // under the mouse, and no key after it hides where the Cursor went.
  const scrolled = () => grid.evaluate((element) => element.scrollTop);
  for (let presses = 0; presses < 12 && (await scrolled()) < 100; presses++) {
    await page.keyboard.press("j");
    await page.evaluate(
      () =>
        new Promise((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(resolve)),
        ),
    );
  }
  expect(await scrolled()).toBeGreaterThan(100);
  const under = () =>
    page.evaluate(
      ([x, y]) =>
        document.elementFromPoint(x, y)?.closest<HTMLElement>("[data-focus-id]")
          ?.dataset.focusId,
      [mouse.x + mouse.width / 2, mouse.y + mouse.height / 2],
    );
  await expect.poll(under).toMatch(/^big-/);
  // The browser has reported the hover the scroll made.
  await expect
    .poll(async () =>
      headline(page, (await under()) as string).evaluate((strip) =>
        strip.matches(":hover"),
      ),
    )
    .toBe(true);
  const [held] = await cursor(page);
  expect(held).toMatch(/^below-/);
  await expect(
    page.locator(`[data-item-id="${held}"] .cell-main`),
  ).toBeFocused();

  // A real move, however small, hands the Cursor to what is under it.
  const reached = await under();
  await page.mouse.move(
    mouse.x + mouse.width / 2 + 2,
    mouse.y + mouse.height / 2,
  );
  await expect.poll(() => cursor(page)).toEqual([reached]);
});

test("a Read Headline dims in the Unread view and says so, in the cell and the shelf", async ({
  page,
}) => {
  const big = story("big", 20);
  await openEntries(page, [
    item("left", "L"),
    {
      ...big,
      items: big.items.map((member, index) => ({
        ...member,
        read: [1, 2, 5].includes(index),
      })),
    },
    item("right", "L"),
  ]);
  await more(page, "big").click();
  await expect(shelfHeadlines(page)).toHaveCount(19);
  await parkMouse(page);
  /** Its title's ink, then its feed line's, as the theme's tokens. */
  const inks = (id: string) =>
    headline(page, id).evaluate((strip) => {
      const probe = document.createElement("i");
      strip.append(probe);
      const tokens = new Map(
        ["secondary", "tertiary", "quaternary"].map((name) => {
          probe.style.color = `var(--fg-${name})`;
          return [getComputedStyle(probe).color, name];
        }),
      );
      probe.remove();
      return [".story-related-title", ".story-related-source", "b"].map(
        (part) => {
          const element = strip.querySelector(part);
          return element ? tokens.get(getComputedStyle(element).color) : "";
        },
      );
    });
  // The first two are Read, one in the cell and one in the shelf; the fifth
  // repeats the Lead, so it has only its feed line.
  for (const id of ["big-1", "big-2"]) {
    expect(await inks(id)).toEqual(["tertiary", "quaternary", ""]);
    await expect(headline(page, id)).toHaveAccessibleName(/, read$/);
  }
  expect(await inks("big-5")).toEqual(["", "quaternary", "quaternary"]);
  expect(await inks("big-3")).toEqual(["secondary", "tertiary", ""]);
  // A repeat's feed name is no louder than a Headline's title.
  expect(await inks("big-10")).toEqual(["", "tertiary", "secondary"]);
  await expect(headline(page, "big-3")).not.toHaveAccessibleName(/read$/);

  // With Read Items shown the dots tell them apart, so nothing dims.
  await page.getByRole("switch", { name: "Unread", exact: true }).uncheck();
  await more(page, "big").or(less(page, "big")).waitFor();
  if (await more(page, "big").count()) await more(page, "big").click();
  await expect(shelfHeadlines(page)).toHaveCount(19);
  expect(await inks("big-2")).toEqual(["secondary", "tertiary", ""]);
  await expect(headline(page, "big-2")).toHaveAccessibleName(/, read$/);
});

test("each Headline wears its own Feed's badge", async ({ page }) => {
  await openEntries(page, [item("left", "L"), story("big", 20)]);
  await more(page, "big").click();
  await expect(shelfHeadlines(page)).toHaveCount(19);
  await expect(shelfHeadlines(page).locator(".source-badge")).toHaveCount(19);
  await expect(page.locator(".story-headline > .icon")).toHaveCount(0);
});

test("a shelf taller than the grid ends on its own Show less, which returns to the Story", async ({
  page,
}) => {
  const { grid } = await openEntries(
    page,
    [
      item("left", "L"),
      story("big", 40),
      item("right", "L"),
      ...singles("below", 3, "L"),
    ],
    { height: 700 },
  );
  const close = shelf(page).getByRole("button", { name: "Show less" });
  for (const input of ["pointer", "key"] as const) {
    // Six lines fit the grid with the cell's own button; ten don't.
    await more(page, "big").click();
    await expect(shelfHeadlines(page)).toHaveCount(23);
    await expect(close).toHaveCount(0);
    await shelf(page).getByRole("button", { name: "+16 more" }).click();
    await expect(shelfHeadlines(page)).toHaveCount(39);
    await close.scrollIntoViewIfNeeded();
    // The last strip, the button and the shelf's edge meet with no gap.
    await expect
      .poll(() =>
        shelf(page).evaluate((panel) => {
          const bottom = (selector: string) =>
            Math.max(
              ...[...panel.querySelectorAll(selector)].map(
                (element) => element.getBoundingClientRect().bottom,
              ),
            );
          return [
            Math.round(
              (panel.querySelector(".shelf-close")?.getBoundingClientRect()
                .top ?? 0) - bottom(".story-headline"),
            ),
            Math.round(
              panel.getBoundingClientRect().bottom - bottom(".shelf-close"),
            ),
          ];
        }),
      )
      .toEqual([-1, 1]);
    if (input === "pointer") await close.click();
    else {
      await parkMouse(page);
      await close.press("Enter");
    }
    await expect(shelf(page)).toHaveCount(0);
    await expect(cellOf(page, "big").locator(".story-lead")).toBeFocused();
    // After a press the mouse still rests on a cell, which has the Cursor.
    if (input === "key")
      await expect.poll(() => cursor(page)).toEqual(["story:big"]);
    await expect(more(page, "big")).toBeInViewport({ ratio: 1 });
    await grid.evaluate((element) => element.scrollTo(0, 0));
  }
});

test("e opens and closes the shelf of the Story the Cursor is on, from its Headlines too", async ({
  page,
}) => {
  await openEntries(page, [
    item("left", "L"),
    story("big", 20),
    story("two", 2),
    ...singles("below", 3, "L"),
  ]);
  await parkMouse(page);
  await cellOf(page, "big").locator(".story-lead").focus();
  await page.keyboard.press("e");
  await expect(shelfHeadlines(page)).toHaveCount(19);
  await expect.poll(() => cursor(page)).toEqual(["story:big"]);
  await page.keyboard.press("e");
  await expect(shelf(page)).toHaveCount(0);

  // From the shelf, the Cursor and the focus go back to the Story with it.
  await page.keyboard.press("e");
  await headline(page, "big-9").focus();
  await expect.poll(() => cursor(page)).toEqual(["big-9"]);
  await page.keyboard.press("e");
  await expect(shelf(page)).toHaveCount(0);
  await expect(cellOf(page, "big").locator(".story-lead")).toBeFocused();

  // From the Headline its cell keeps, they stay.
  await headline(page, "big-1").focus();
  await page.keyboard.press("e");
  await expect(shelfHeadlines(page)).toHaveCount(19);
  await page.keyboard.press("e");
  await expect(shelf(page)).toHaveCount(0);
  await expect(headline(page, "big-1")).toBeFocused();

  // A Story that shows every Headline, and an Item, have nothing to open.
  for (const quiet of [
    cellOf(page, "two").locator(".story-lead"),
    page.locator('[data-item-id="left"] .cell-main'),
  ]) {
    await quiet.focus();
    await page.keyboard.press("e");
    await expect(quiet).toBeFocused();
    await expect(shelf(page)).toHaveCount(0);
  }

  await page.keyboard.press("?");
  await expect(
    page.getByRole("dialog", { name: "Keyboard", exact: true }),
  ).toContainText("Show / hide a Story's other Headlines");
});
