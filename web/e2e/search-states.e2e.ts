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

/** A promise and the function that settles it. */
function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((settle) => {
    resolve = settle;
  });
  return { resolve, promise };
}

/** A response the test answers when it chooses: `arrived` settles as the
 * request reaches the stub, and the stub answers once `release` is called. */
function held() {
  const arrived = deferred();
  const released = deferred();
  return {
    arrived: arrived.promise,
    release: released.resolve,
    /** Waits for the release, then answers with `answer`. */
    async answer(route: Route, json: unknown) {
      arrived.resolve();
      await released.promise;
      await route.fulfill({ json });
    },
  };
}

/** Releases `request`'s held answer and waits until the page has had it and
 * the frames after it, so an answer the app would wrongly take has shown. */
async function releaseAndSettle(
  page: Page,
  answer: ReturnType<typeof held>,
  matches: (url: URL) => boolean,
) {
  const finished = page.waitForEvent("requestfinished", (request) =>
    matches(new URL(request.url())),
  );
  answer.release();
  await finished;
  await page.evaluate(
    () =>
      new Promise<void>((resolve) =>
        requestAnimationFrame(() =>
          requestAnimationFrame(() => setTimeout(resolve)),
        ),
      ),
  );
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
/** Similar's polite live region. */
const similarStatus = (page: Page) => similar(page).getByRole("status");
const gridCursorID = async (page: Page) => {
  const id = await page
    .locator(".grid-scroll .grid-cell.focused")
    .getAttribute("data-item-id");
  if (!id) throw new Error("no grid Cursor");
  return id;
};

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

    // Retry keeps Enter for itself: Search's keys once cancelled it (#153).
    test("Enter on a failed Search's focused Retry retries", async ({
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
      const retry = results(page).getByRole("button", { name: "Retry" });
      await retry.focus();
      await page.keyboard.press("Enter");
      await expect(resultCells(page)).toHaveCount(4);
      await expect(searchStatus(page)).toHaveText("4 Items found");
      expect(calls).toBe(2);
    });

    test("a held first answer shows both groups' placeholders, then the answer", async ({
      page,
    }) => {
      const first = held();
      await openApp(page, {
        search: (query, route) => first.answer(route, answer(query)),
      });
      await search(page, "topic");
      await first.arrived;
      const placeholders = results(page).locator(".search-placeholder");
      await expect(placeholders.locator("header span")).toHaveText([
        "Matches",
        "Near matches",
      ]);
      await expect(
        placeholders.nth(0).locator(".search-cell-grid i"),
      ).toHaveCount(2);
      await expect(
        placeholders.nth(1).locator(".search-cell-grid i"),
      ).toHaveCount(2);
      await expect(results(page)).not.toContainText("Related");
      await expect(results(page).locator(".search-answer")).toHaveAttribute(
        "aria-busy",
        "true",
      );
      await expect(searchStatus(page)).toHaveText("");

      first.release();
      await expect(resultCells(page)).toHaveCount(4);
      await expect(placeholders).toHaveCount(0);
      await expect(
        results(page).locator(".search-section > header span"),
      ).toHaveText(["Matches · Live"]);
      await expect(results(page).locator(".search-answer")).not.toHaveAttribute(
        "aria-busy",
      );
      await expect(searchStatus(page)).toHaveText("4 Items found");
    });

    test("a newer query dims the old answer and sets aria-busy until its own arrives", async ({
      page,
    }) => {
      const second = held();
      await openApp(page, {
        search: (query, route) =>
          query === "second"
            ? second.answer(route, answer(query, 2))
            : route.fulfill({ json: answer(query) }),
      });
      await search(page, "first");
      await expect(resultCells(page)).toHaveCount(4);
      const answerBox = results(page).locator(".search-answer");
      await expect(answerBox).not.toHaveAttribute("aria-busy");
      await expect(searchStatus(page)).toHaveText("4 Items found");

      await searchInput(page).fill("second");
      await second.arrived;
      await expect(answerBox).toHaveAttribute("aria-busy", "true");
      await expect
        .poll(() =>
          answerBox.evaluate((node) => getComputedStyle(node).opacity),
        )
        .toBe("0.45");
      // The old answer stays, dimmed, rather than placeholders.
      await expect(resultCells(page)).toHaveCount(4);
      await expect(resultCells(page).first()).toHaveAttribute(
        "data-search-id",
        "first-0",
      );
      await expect(results(page).locator(".search-placeholder")).toHaveCount(0);
      await expect(searchStatus(page)).toHaveText("");

      second.release();
      await expect(resultCells(page)).toHaveCount(2);
      await expect(resultCells(page).first()).toHaveAttribute(
        "data-search-id",
        "second-0",
      );
      await expect(answerBox).not.toHaveAttribute("aria-busy");
      await expect
        .poll(() =>
          answerBox.evaluate((node) => getComputedStyle(node).opacity),
        )
        .toBe("1");
      await expect(searchStatus(page)).toHaveText("2 Items found");
    });

    test("an empty answer says Nothing found, and how Search looked", async ({
      page,
    }) => {
      await openApp(page, {
        search: (query, route) =>
          route.fulfill({
            json: {
              ...answer(query, 0),
              semantic_available: query !== "words only",
            },
          }),
      });
      await search(page, "nothing here");
      const empty = results(page).locator(".search-empty");
      await expect(empty.locator("h2")).toHaveText(
        "Nothing found for “nothing here”.",
      );
      await expect(empty.locator("p")).toHaveText(
        "Search looks for these words, and for Items close in meaning or picture. Try fewer words, or describe the topic.",
      );
      await expect(searchStatus(page)).toHaveText("Nothing found");

      await searchInput(page).fill("words only");
      await expect(empty.locator("h2")).toHaveText(
        "Nothing found for “words only”.",
      );
      await expect(empty.locator("p")).toHaveText(
        "Meaning search is unavailable right now, so Search looked for these words only.",
      );
      await expect(searchStatus(page)).toHaveText("Nothing found");
    });

    test("a late, older Search answer never replaces a newer one", async ({
      page,
    }) => {
      const older = held();
      await openApp(page, {
        search: (query, route) =>
          query === "older"
            ? older.answer(route, answer(query, 6))
            : route.fulfill({ json: answer(query) }),
      });
      await search(page, "older");
      await older.arrived;
      await searchInput(page).fill("newer");
      await expect(resultCells(page)).toHaveCount(4);
      await expect(searchStatus(page)).toHaveText("4 Items found");

      await releaseAndSettle(
        page,
        older,
        (url) =>
          url.pathname === "/api/search" &&
          url.searchParams.get("q") === "older",
      );
      await expect(resultCells(page)).toHaveCount(4);
      await expect(resultCells(page).first()).toHaveAttribute(
        "data-search-id",
        "newer-0",
      );
      await expect(searchStatus(page)).toHaveText("4 Items found");
    });

    test("a failed Similar shows in place with Retry, and no toast", async ({
      page,
    }) => {
      let calls = 0;
      await openApp(page, {
        similar: (id, route) =>
          ++calls === 1
            ? route.fulfill({ status: 500, json: { error: "boom" } })
            : route.fulfill({ json: { items: neighbours(id) } }),
      });
      await page.keyboard.press("r");
      await expect(similar(page)).toContainText("Couldn't load Similar Items.");
      // Said politely, as Search's failure is, rather than as an alert.
      await expect(similarStatus(page)).toHaveText(
        "Couldn't load Similar Items.",
      );
      await expect(similar(page).getByRole("alert")).toHaveCount(0);
      await expect(similar(page)).not.toContainText("Nothing close yet.");
      await expectNoToast(page);

      await similar(page).getByRole("button", { name: "Retry" }).click();
      await expect(similarCells(page)).toHaveCount(3);
      await expect(similar(page)).not.toContainText("Couldn't load");
      await expect(similarStatus(page)).toHaveText("3 Similar Items");
      // Focus stays in Similar as its Retry goes.
      await expect
        .poll(() =>
          similar(page).evaluate((node) =>
            node.contains(document.activeElement),
          ),
        )
        .toBe(true);
      expect(calls).toBe(2);
    });

    test("an empty Similar answer says Nothing found", async ({ page }) => {
      await openApp(page, {
        similar: (_id, route) => route.fulfill({ json: { items: [] } }),
      });
      await page.keyboard.press("r");
      await expect(similar(page)).toContainText("Nothing close yet.");
      await expect(similarStatus(page)).toHaveText("Nothing found");
    });

    test("a late, older Similar answer never replaces a newer one", async ({
      page,
    }) => {
      const late = held();
      // A walk's source is one of the first source's Similar Items.
      await openApp(page, {
        similar: (id, route) =>
          id.includes("-near-")
            ? late.answer(route, { items: neighbours(id) })
            : route.fulfill({ json: { items: neighbours(id) } }),
      });
      const source = await gridCursorID(page);
      const walked = `${source}-near-0`;
      await page.keyboard.press("r");
      await expect(similarCells(page)).toHaveCount(3);
      // r on Similar's first cell walks to it, whose answer is held; Back
      // returns to the source, whose answer comes at once.
      await page.keyboard.press("r");
      await late.arrived;
      await page.goBack();
      await expect(similarCells(page).first()).toHaveAttribute(
        "data-similar-id",
        `${source}-near-0`,
      );

      await releaseAndSettle(page, late, (url) =>
        url.pathname.startsWith(`/api/items/${walked}/similar`),
      );
      await expect(similarCells(page)).toHaveCount(3);
      await expect(similarCells(page).first()).toHaveAttribute(
        "data-similar-id",
        `${source}-near-0`,
      );
    });
  });
}
