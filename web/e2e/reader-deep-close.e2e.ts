import { stubGridAPI } from "./grid-header";
import { openReader } from "./reader";
import { expect, type Page, test } from "./test";
import { line, touchFrames } from "./touch";

// Closing the reader after a long walk lands on the last Item's cell, however
// far the walk went: the grid mounts only the cells near its scroll, so the
// grid scrolls to that Item's place, waits for its cell, then focuses it with
// the Cursor on it (#203). A walk of 30 runs well past the cells the grid
// keeps mounted at either width; a shallow one stays inside them.

const published = "2026-09-07T20:00:00Z";
const count = 40;
const items = Array.from({ length: count }, (_, index) => {
  const id = `item-${index + 1}`;
  return {
    item_id: id,
    feed_id: "daily",
    feed_title: "Daily",
    connector: "rss",
    url: `https://example.com/${id}`,
    title: `Item ${index + 1} headline`,
    summary: `Summary of item ${index + 1}`,
    published_ts: published,
    fetched_ts: published,
    has_body: true,
    body_url: `/archive/${id}.html`,
    score: 0.5,
    size: index % 3 === 0 ? "L" : "M",
    read: false,
    signal: 0,
    hearted: false,
    why: { feed_title: "Daily" },
    media_url: "/sema-mark.svg",
    media_w: 1600,
    media_h: 1000,
  };
});

async function openFirst(page: Page, width: number) {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.setViewportSize({ width, height: 844 });
  await stubGridAPI(page, {
    feeds: () => [],
    counts: () => ({}),
    items: () => items,
  });
  await page.route("**/archive/item-*.html", (route) =>
    route.fulfill({
      contentType: "text/html",
      body: "<p>An ordinary paragraph of article text, long enough to take a swipe of its own.</p>".repeat(
        6,
      ),
    }),
  );
  await page.goto("/");
  const first = page.locator('[data-item-id="item-1"] .cell-main');
  await expect(first).toBeVisible();
  await first.focus();
  await page.keyboard.press("Enter");
  await expect(openReader(page).locator(".article h1")).toHaveText(
    "Item 1 headline",
  );
}

/** Where the grid stands after the close: the cell holding focus, the
 * Cursor's cell, and whether the last Item's cell shows whole in the grid. */
const gridPlace = (page: Page, id: string) =>
  page.evaluate((id) => {
    const scroller = document.querySelector(".grid-scroll");
    const cell = document.querySelector(
      `.grid-scroll [data-item-id="${CSS.escape(id)}"]`,
    );
    const view = scroller?.getBoundingClientRect();
    const box = cell?.getBoundingClientRect();
    return {
      focused:
        document.activeElement
          ?.closest<HTMLElement>("[data-item-id]")
          ?.getAttribute("data-item-id") ?? "none",
      cursor:
        document
          .querySelector<HTMLElement>(".grid-scroll .grid-cell.focused")
          ?.getAttribute("data-item-id") ?? "none",
      inView:
        !!view &&
        !!box &&
        box.top >= view.top - 0.5 &&
        box.bottom <= Math.min(view.bottom, window.innerHeight) + 0.5,
    };
  }, id);

const closes = {
  Escape: (page: Page) => page.keyboard.press("Escape"),
  Back: (page: Page) => page.goBack(),
  "the Back button": (page: Page) =>
    openReader(page)
      .getByRole("button", { name: "Back to grid", exact: true })
      .filter({ visible: true })
      .click(),
};

async function expectLandedOn(page: Page, id: string) {
  await expect(page.locator(".reader")).toHaveCount(0);
  await expect
    .poll(() => gridPlace(page, id))
    .toEqual({ focused: id, cursor: id, inView: true });
}

/** The open reader's title once its article has slid into place, where a
 * finger can land on it, else "moving". */
const settledTitle = (page: Page) =>
  page.evaluate(() => {
    const reader = document.querySelector(".reader:not(.closing)");
    const scroller = reader?.querySelector(".reader-scroll");
    if (
      !scroller ||
      getComputedStyle(scroller).transform !== "matrix(1, 0, 0, 1, 0, 0)"
    )
      return "moving";
    return reader?.querySelector(".article h1")?.textContent ?? "none";
  });

/** Walks the reader `steps` Items on from Item 1 by `next`, waiting for each,
 * and checks the last Item's cell is mounted under the reader only when the
 * walk is shallow, so a deep walk does reach past the mounted cells. Thirty
 * steps run long, so each is checked every frame rather than on the backing
 * off retries of a locator's. */
async function walk(page: Page, steps: number, next: () => Promise<void>) {
  for (let item = 2; item <= steps + 1; item += 1) {
    await next();
    await expect
      .poll(() => settledTitle(page), { intervals: [16] })
      .toBe(`Item ${item} headline`);
  }
  await expect(
    page.locator(`.grid-scroll [data-item-id="item-${steps + 1}"]`),
  ).toHaveCount(steps >= 30 ? 0 : 1);
}

for (const width of [390, 1280]) {
  // A phone taps Next, as it has no hover to move the Cursor; a desktop clicks
  // it.
  test.describe(`by Next at ${width}px`, () => {
    test.use({ hasTouch: width === 390 });

    for (const [close, act] of Object.entries(closes)) {
      for (const [steps, depth] of [
        [30, "30 Items deep"],
        [10, "10 Items deep, inside the mounted cells,"],
      ] as const) {
        test(`${depth} by Next at ${width}px, closed by ${close}, lands on the last Item`, async ({
          page,
        }) => {
          await openFirst(page, width);
          const next = openReader(page)
            .getByRole("button", { name: "Next Item", exact: true })
            .filter({ visible: true });
          await walk(page, steps, () =>
            width === 390 ? next.tap() : next.click(),
          );
          await act(page);
          await expectLandedOn(page, `item-${steps + 1}`);
        });
      }
    }
  });

  test.describe(`by swipe at ${width}px`, () => {
    test.use({ hasTouch: true });

    for (const [close, act] of Object.entries(closes)) {
      test(`30 Items deep by swipe at ${width}px, closed by ${close}, lands on the last Item`, async ({
        page,
      }) => {
        // Thirty swipes, each waited out until the article settles, run past
        // half the default timeout under the resize leg's delayed observers.
        test.slow();
        await openFirst(page, width);
        // Leftward across most of the width, past the 35% that commits Next.
        const swipe = line(
          { x: width * 0.9, y: 500 },
          { x: width * 0.1, y: 500 },
          4,
        ).map((point) => [point]);
        await walk(page, 30, () => touchFrames(page, swipe));
        await act(page);
        await expectLandedOn(page, "item-31");
      });
    }
  });
}

// A cell that mounts late, here because the grid has no layout box for a
// while after the close, still takes focus once it mounts: the grid waits for
// it rather than for a frame or two (#203).
for (const width of [390, 1280]) {
  test(`a deep close at ${width}px waits for a late cell`, async ({ page }) => {
    await openFirst(page, width);
    await walk(page, 30, () => page.keyboard.press("j"));
    await page.addStyleTag({
      content: ".grid-scroll.late-layout { display: none !important; }",
    });
    await page
      .locator(".grid-scroll")
      .evaluate((grid) => grid.classList.add("late-layout"));
    await page.keyboard.press("Escape");
    await expect(page.locator(".reader")).toHaveCount(0);
    // Twenty frames or so, well past any frame budget.
    await page.evaluate(
      () =>
        new Promise<void>((done) => {
          let frames = 20;
          const tick = () =>
            --frames > 0 ? requestAnimationFrame(tick) : done();
          requestAnimationFrame(tick);
        }),
    );
    await page
      .locator(".grid-scroll")
      .evaluate((grid) => grid.classList.remove("late-layout"));
    await expectLandedOn(page, "item-31");
  });
}
