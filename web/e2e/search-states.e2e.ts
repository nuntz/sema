import { stubGridAPI } from "./grid-header";
import { expect, type Page, type Route, test } from "./test";

// Search and Similar say what happened (#147 D8, D13, #152): a failed request
// shows in place with Retry, not as an empty answer and not as a toast; the
// first load shows both groups' placeholders; a newer query dims the old
// results; a late, older answer never replaces a newer one; and a polite live
// region speaks the count, "Nothing found" or the failure.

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

const grid = Array.from({ length: 12 }, (_, index) =>
  item(`grid-${index}`, `Grid item ${index}`),
);

/** Search's answer to `query`: `count` Matches, each named after it. */
const answer = (query: string, count = 4) => ({
  matches: {
    window: Array.from({ length: count }, (_, index) =>
      item(`${query}-${index}`, `${query} ${index}`),
    ),
    archive: [],
  },
  related: { window: [], archive: [] },
  semantic_available: true,
});

/** The Similar Items of `source`, each named after it. */
const neighbours = (source: string, count = 3) =>
  Array.from({ length: count }, (_, index) =>
    item(`${source}-near-${index}`, `Near ${source} ${index}`),
  );

type Handler = (key: string, route: Route) => Promise<void>;

/** The live grid, with Search and Similar answered by `search` and `similar`
 * (by default at once and in full), given the query or the source Item ID. */
async function openApp(
  page: Page,
  handlers: { search?: Handler; similar?: Handler } = {},
) {
  const search =
    handlers.search ??
    ((query, route) => route.fulfill({ json: answer(query) }));
  const similar =
    handlers.similar ??
    ((id, route) => route.fulfill({ json: { items: neighbours(id) } }));
  await stubGridAPI(page, {
    feeds: () => feeds,
    counts: () => ({ review: { all: grid.length, unread: grid.length } }),
    items: () => grid,
    answer: async (_request, url, route) => {
      if (url.pathname === "/api/search") {
        await search(url.searchParams.get("q") ?? "", route);
        return true;
      }
      const source = url.pathname.match(/^\/api\/items\/([^/]+)\/similar$/);
      if (source) {
        await similar(decodeURIComponent(source[1]), route);
        return true;
      }
      return false;
    },
  });
  await page.goto("/");
  await expect(
    page.locator('.grid-scroll [data-item-id="grid-0"]'),
  ).toBeVisible();
}

/** A response the test answers when it chooses. */
function held() {
  let release!: () => void;
  const released = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { release, released };
}

const searchInput = (page: Page) =>
  page.getByRole("searchbox", { name: "Search live and Kept Items" });
const results = (page: Page) => page.locator(".search-results");
const resultCells = (page: Page) => results(page).locator("[data-search-id]");
/** Search's polite live region. */
const searchStatus = (page: Page) => results(page).getByRole("status");
const similar = (page: Page) =>
  page.getByRole("dialog", { name: /^Similar to / });
const similarCells = (page: Page) => similar(page).locator("[data-similar-id]");

/** Opens Search by its key and enters `query` in one input. */
async function search(page: Page, query: string) {
  await page.keyboard.press("/");
  await expect(searchInput(page)).toBeFocused();
  await searchInput(page).fill(query);
}

/** Nothing reported the failure outside the surface it belongs to. */
async function expectNoToast(page: Page) {
  await expect(page.locator(".link-toast")).toHaveCount(0);
  await expect(page.locator(".error-banner")).toHaveCount(0);
}

for (const width of [390, 1280]) {
  test.describe(`at ${width}px`, () => {
    test.use({ viewport: { width, height: 800 } });

    test("a failed Search shows in place with Retry, and no empty state or toast", async ({
      page,
    }) => {
      let calls = 0;
      await openApp(page, {
        search: (query, route) =>
          ++calls === 1
            ? route.fulfill({ status: 500, json: { error: "boom" } })
            : route.fulfill({ json: answer(query) }),
      });
      await search(page, "topic");
      await expect(results(page)).toContainText("Search didn't go through.");
      await expect(searchStatus(page)).toHaveText("Search didn't go through.");
      await expect(results(page).locator(".search-empty")).toHaveCount(0);
      await expect(results(page)).not.toContainText("Nothing found");
      await expectNoToast(page);

      await results(page).getByRole("button", { name: "Retry" }).click();
      await expect(resultCells(page)).toHaveCount(4);
      await expect(searchStatus(page)).toHaveText("4 Items found");
      await expect(results(page)).not.toContainText("didn't go through");
      expect(calls).toBe(2);
    });
  });
}
