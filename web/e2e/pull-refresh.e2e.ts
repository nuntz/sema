import { animationTimeline, startedAnimations } from "./animations";
import { itemCounts, stubGridAPI } from "./grid-header";
import { expect, type Page, test } from "./test";

// Pull to refresh through the App on a phone (#144): the grid tracks the
// finger, a pull short of the threshold fetches nothing, and the result counts
// what the pull inserted and says so in a live region.

const feeds = [
  {
    feed_id: "daily",
    title: "Daily",
    url: "https://example.com/feed",
    connector: "rss",
    tags: [],
    muted: false,
    status: "ok",
    item_count: 2,
  },
];

const item = (id: string, fetched: string) => ({
  item_id: id,
  feed_id: "daily",
  feed_title: "Daily",
  connector: "rss",
  url: `https://example.com/${id}`,
  title: id,
  summary: `Summary of ${id}`,
  summary_source: "feed",
  published_ts: fetched,
  fetched_ts: fetched,
  has_body: false,
  extract_quality: 0.8,
  score: 0.5,
  size: "M",
  read: false,
  signal: 0,
  hearted: false,
});

const first = item("First", "2026-09-07T07:00:00Z");
const second = item("Second", "2026-09-07T06:00:00Z");
const arrival = item("Arrival", "2026-09-08T01:00:00Z");

interface Grid {
  /** The Items `/api/items` answers with; a step may add an arrival. */
  items: unknown[];
  /** How many times the grid has asked for its Items. */
  requests: number;
}

async function openGrid(page: Page): Promise<Grid> {
  const grid: Grid = { items: [first, second], requests: 0 };
  await stubGridAPI(page, {
    feeds: () => feeds,
    counts: () => itemCounts(feeds),
    items: () => {
      grid.requests++;
      return grid.items;
    },
  });
  await page.goto("/");
  await expect(page.locator('[data-item-id="First"]')).toBeVisible();
  return grid;
}

/** A finger down on the grid, moved straight down by `distance` in eight
 * steps; `release` lifts it, which the caller does itself to read mid-drag. */
async function pull(page: Page, distance: number) {
  const cdp = await page.context().newCDPSession(page);
  const x = 195;
  const y = 320;
  await cdp.send("Input.dispatchTouchEvent", {
    type: "touchStart",
    touchPoints: [{ x, y, id: 0 }],
  });
  for (let step = 1; step <= 8; step++)
    await cdp.send("Input.dispatchTouchEvent", {
      type: "touchMove",
      touchPoints: [{ x, y: y + (distance * step) / 8, id: 0 }],
    });
  return async () => {
    await cdp.send("Input.dispatchTouchEvent", {
      type: "touchEnd",
      touchPoints: [],
    });
    await cdp.detach();
  };
}

const canvas = (page: Page) => page.locator(".virtual-canvas");
const result = (page: Page) => page.locator(".grid-scroll").getByRole("status");

test.describe("pull to refresh on a phone", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true });

  test("a pull short of the threshold fetches nothing and the grid returns", async ({
    page,
  }) => {
    const grid = await openGrid(page);
    const before = grid.requests;
    // 100px of finger is 55px of pull, short of the 64px threshold.
    const short = await pull(page, 100);
    await expect(canvas(page)).not.toHaveCSS("transform", "none");
    await short();
    await expect(canvas(page)).toHaveCSS("transform", "none");
    await expect(page.locator(".pull-refresh")).toHaveCount(0);
    // A full pull then fetches once: had the short one fetched too, the
    // count would be two by the time this one's result shows.
    const full = await pull(page, 200);
    await full();
    await expect(result(page)).toHaveText("up to date");
    expect(grid.requests).toBe(before + 1);
  });

  test("a pull past the threshold refreshes once and announces it", async ({
    page,
  }) => {
    const grid = await openGrid(page);
    // The live region is there before anything is said in it.
    await expect(result(page)).toHaveText("");
    const before = grid.requests;
    const release = await pull(page, 200);
    await release();
    await expect(result(page)).toHaveText("up to date");
    expect(grid.requests).toBe(before + 1);
  });

  test("an Item a poll already holds counts as new", async ({ page }) => {
    const grid = await openGrid(page);
    grid.items = [arrival, first, second];
    await page.evaluate(() => window.dispatchEvent(new Event("focus")));
    await expect(
      page.getByRole("button", { name: "1 new", exact: true }),
    ).toBeVisible();
    const release = await pull(page, 200);
    await release();
    await expect(result(page)).toHaveText("1 new");
    await expect(page.locator('[data-item-id="Arrival"]')).toBeVisible();
  });

  test("the grid follows the finger without a transition, and eases back on release", async ({
    page,
  }) => {
    await openGrid(page);
    const hold = await animationTimeline(page);
    await hold(true);
    const release = await pull(page, 100);
    await expect(canvas(page)).not.toHaveCSS("transform", "none");
    await expect
      .poll(async () =>
        (await startedAnimations(canvas(page))).filter((entry) =>
          entry.includes(" on .virtual-canvas"),
        ),
      )
      .toEqual([]);
    await hold(false);
    // The release eases back. Under SEMA_E2E_STRESS=resize the held timeline
    // still stepped the release's 180ms transition to its end before a poll
    // listed it, so this reads the transition the release runs under.
    await expect(canvas(page)).toHaveCSS("transition-duration", "0s");
    await release();
    await expect(canvas(page)).toHaveCSS("transition-duration", "0.18s");
    await expect(canvas(page)).toHaveCSS("transform", "none");
  });
});
