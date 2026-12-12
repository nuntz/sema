import type { Feed, Item } from "../src/types";
import { phoneViewportMaxWidth } from "../src/viewport";
import { expect, type Page, test } from "./test";

// Grid-level states through the App (#94): what the grid says when a load
// fails, when the Live Window is empty, and on first run.

const item: Item = {
  item_id: "first",
  feed_id: "daily",
  feed_title: "Daily",
  url: "https://example.com/first",
  title: "First article",
  summary: "An article",
  published_ts: new Date().toISOString(),
  fetched_ts: new Date().toISOString(),
  has_body: false,
  media_url: undefined,
  score: 0.5,
  size: "M",
  read: false,
  connector: "rss",
  signal: 0,
  hearted: false,
} as Item;

const feed = {
  feed_id: "daily",
  url: "https://example.com/feed",
  connector: "rss",
  title: "Daily",
  tags: [],
  muted: true,
  hide_shorts: false,
  always_generate: false,
  fetch_interval_h: 24,
  error_count: 0,
  next_fetch_at: "",
  prior: 0,
  prior_signals: 0,
  status: "muted",
} as unknown as Feed;

/** The API behind the App: each endpoint either answers or fails with a 500,
 * and a test flips them between steps. */
interface Stub {
  failItems: boolean;
  /** The status a failing Item load answers with. */
  failStatus: number;
  items: Item[];
  stories: unknown[];
  archive: Item[];
  feeds: Feed[];
  signalCount: number;
  tagPref: string;
  /** The order the profile last chose. */
  orderPref: "interest" | "chrono";
  /** Held Item loads answer once it resolves. */
  gate?: Promise<void>;
}

async function openApp(page: Page, initial: Partial<Stub> = {}) {
  const stub: Stub = {
    failItems: false,
    failStatus: 500,
    items: [item],
    stories: [],
    archive: [],
    feeds: [feed],
    signalCount: 0,
    tagPref: "",
    orderPref: "interest",
    ...initial,
  };
  await page.addInitScript(() => localStorage.setItem("sema.signed-in", "1"));
  await page.route("**/api/**", async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (!path.startsWith("/api/")) return route.continue();
    if (route.request().method() !== "GET")
      return route.fulfill({ status: 204 });
    if (path === "/api/me")
      return route.fulfill({
        json: {
          profile: {
            email: "reader@example.com",
            order_pref: stub.orderPref,
            tag_pref: stub.tagPref,
            heart_count: 0,
          },
          heart_count: 0,
          signal_count: stub.signalCount,
          model: {
            explicit_count: 0,
            liked_count: 0,
            disliked_count: 0,
            implicit_count: 0,
          },
        },
      });
    if (
      path === "/api/items" ||
      path === "/api/stories" ||
      path === "/api/archive"
    ) {
      await stub.gate;
      if (stub.failItems)
        return route.fulfill({
          status: stub.failStatus,
          contentType: "text/plain",
          body: "Internal Server Error",
        });
      return route.fulfill({
        json:
          path === "/api/stories"
            ? { stories: stub.stories }
            : {
                items: path === "/api/items" ? stub.items : stub.archive,
                next_cursor: null,
              },
      });
    }
    if (path === "/api/feeds")
      return route.fulfill({ json: { feeds: stub.feeds } });
    if (path === "/api/feeds/counts")
      return route.fulfill({ json: { feeds: {} } });
    return route.fulfill({ json: {} });
  });
  await page.goto("/");
  return stub;
}

test("a failed first load shows the error state, and Retry loads the grid", async ({
  page,
}) => {
  const stub = await openApp(page, { failItems: true });
  const state = page.getByRole("alert").filter({
    has: page.getByRole("heading", { name: "Couldn't load the Front Page" }),
  });
  await expect(state).toBeVisible();
  await expect(state).toContainText(
    "The server returned an error. Your Feeds and Kept Items are safe.",
  );
  await expect(page.locator(".cold-start")).toHaveCount(0);
  await expect(page.getByText("Internal Server Error")).toHaveCount(0);

  stub.failItems = false;
  await state.getByRole("button", { name: "Retry", exact: true }).click();
  await expect(page.locator('[data-item-id="first"]')).toBeVisible();
  await expect(state).toHaveCount(0);
});

for (const width of [1280, phoneViewportMaxWidth - 1]) {
  test(`a failed refresh at ${width}px keeps the grid under a banner below the Tag strip`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 900 });
    const stub = await openApp(page);
    const cell = page.locator('[data-item-id="first"]');
    await expect(cell).toBeVisible();

    stub.failItems = true;
    // Returning to the window polls for new Items: the refresh that fails.
    await page.evaluate(() => window.dispatchEvent(new Event("focus")));
    const banner = page.locator(".error-banner");
    await expect(banner).toHaveText(
      /Couldn't refresh: server error\. Showing what was loaded\./,
    );
    await expect(banner.getByRole("button", { name: "Retry" })).toBeVisible();
    await expect(
      banner.getByRole("button", { name: "Dismiss error" }),
    ).toBeVisible();
    await expect(cell).toBeVisible();
    await expect(page.locator(".grid-state")).toHaveCount(0);

    const strip = page.locator(".tag-strip:not(.tag-strip--collapsed)");
    if (width < phoneViewportMaxWidth) {
      await expect(strip).toBeVisible();
      await expect
        .poll(async () => {
          const [stripBox, bannerBox] = await Promise.all([
            strip.boundingBox(),
            banner.boundingBox(),
          ]);
          if (!stripBox || !bannerBox) return "missing";
          return bannerBox.y - (stripBox.y + stripBox.height);
        })
        .toBeGreaterThanOrEqual(0);
      // The banner holds its own room: the first row starts below it.
      await expect
        .poll(async () => {
          const [bannerBox, cellBox] = await Promise.all([
            banner.boundingBox(),
            cell.boundingBox(),
          ]);
          if (!bannerBox || !cellBox) return "missing";
          return cellBox.y - (bannerBox.y + bannerBox.height);
        })
        .toBeGreaterThanOrEqual(0);
    }

    stub.failItems = false;
    await banner.getByRole("button", { name: "Retry" }).click();
    await expect(banner).toHaveCount(0);
    await expect(cell).toBeVisible();
  });
}

test("Feeds with nothing live show the Live Window state, not first run", async ({
  page,
}) => {
  await openApp(page, { items: [] });
  const state = page.locator(".grid-state").filter({
    has: page.getByRole("heading", { name: "Nothing in the Live Window" }),
  });
  await expect(state).toBeVisible();
  await expect(state).toContainText(/Expired|Muted|fetched/);
  await expect(page.locator(".cold-start")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Import OPML" })).toHaveCount(
    0,
  );
  await expect(page.getByText("You're all caught up")).toHaveCount(0);
});

test("no Feeds shows first run with the user's Signal count", async ({
  page,
}) => {
  await openApp(page, { items: [], feeds: [], signalCount: 7 });
  const coldStart = page.locator(".cold-start");
  await expect(coldStart).toBeVisible();
  await expect(coldStart.locator("p")).toHaveText(
    "Sema starts newest-first and sizes Items by their media and recency. Boost or Bury ten Items and the grid starts ranking by what you read.",
  );
  await expect(coldStart.locator("small")).toHaveText(
    "ranking starts at 10 Signals · 7 so far",
  );
  await expect(
    coldStart.getByRole("button", { name: "Import OPML" }),
  ).toBeVisible();
});

for (const width of [320, phoneViewportMaxWidth - 1]) {
  test(`first-run copy keeps a 12px gutter at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 800 });
    await openApp(page, { items: [], feeds: [] });
    const copy = page.locator(".cold-start p");
    await expect(copy).toBeVisible();
    await expect
      .poll(() =>
        copy.evaluate((element) => {
          const box = element.getBoundingClientRect();
          const viewport = document.documentElement.clientWidth;
          return Math.min(box.left, viewport - box.right);
        }),
      )
      .toBeGreaterThanOrEqual(12);
  });
}

test("loading names the Front Page and the Archive", async ({ page }) => {
  let open!: () => void;
  const stub = await openApp(page, {
    gate: new Promise<void>((resolve) => {
      open = resolve;
    }),
  });
  await expect(page.locator(".loading-screen")).toHaveText(
    "Loading the Front Page…",
  );
  open();
  await expect(page.locator('[data-item-id="first"]')).toBeVisible();

  stub.gate = new Promise<void>((resolve) => {
    open = resolve;
  });
  await page.keyboard.press("g");
  await page.keyboard.press("r");
  await expect(page.locator(".loading-screen")).toHaveText(
    "Loading the Archive…",
  );
  open();
  await expect(
    page.getByRole("heading", { name: "Nothing kept yet" }),
  ).toBeVisible();
});

// The Front Page is the grid in interest order; Chrono order is a plain Item
// list, so its states name it by its label, Latest (GLOSSARY, #93, #101).
test("loading and a failed load in Chrono order name Latest", async ({
  page,
}) => {
  let open!: () => void;
  const stub = await openApp(page, {
    orderPref: "chrono",
    gate: new Promise<void>((resolve) => {
      open = resolve;
    }),
  });
  await expect(page.locator(".loading-screen")).toHaveText("Loading Latest…");
  open();
  await expect(page.locator('[data-item-id="first"]')).toBeVisible();

  stub.failItems = true;
  await page.reload();
  const state = page.getByRole("alert").filter({
    has: page.getByRole("heading", { name: "Couldn't load Latest" }),
  });
  await expect(state).toBeVisible();
});

test("a failed Archive load names the Archive", async ({ page }) => {
  const stub = await openApp(page);
  await expect(page.locator('[data-item-id="first"]')).toBeVisible();
  stub.failItems = true;
  await page.keyboard.press("g");
  await page.keyboard.press("r");
  await expect(
    page.getByRole("heading", { name: "Couldn't load the Archive" }),
  ).toBeVisible();
  await expect(page.locator(".cold-start")).toHaveCount(0);
});

test("an empty Scope in the Archive speaks of Kept Items", async ({ page }) => {
  await openApp(page, {
    tagPref: "design",
    feeds: [{ ...feed, muted: false, status: "ok", tags: ["design"] }],
  });
  await expect(page.locator('[data-item-id="first"]')).toBeVisible();
  await page.keyboard.press("g");
  await page.keyboard.press("r");
  const state = page.locator(".archive-empty");
  await expect(state.getByRole("heading")).toHaveText("No Items in #design");
  await expect(state.locator("p")).toHaveText("No Kept Items in this Scope.");
  await expect(
    state.getByRole("button", { name: "Show all feeds", exact: true }),
  ).toBeVisible();
});

test("a 401 on the first load returns to sign-in, not the error state", async ({
  page,
}) => {
  await openApp(page, { failItems: true, failStatus: 401 });
  await expect(page.locator(".signin-card")).toBeVisible();
  await expect(page.locator(".grid-state")).toHaveCount(0);
});

// A cell's Kept marker or chip is aria-hidden, so its Open label says "kept":
// on Grid and Story cells as on Search and Similar ones (#184). In the
// Archive every Item is Kept, so the label stays silent about it.
for (const width of [phoneViewportMaxWidth - 1, 1280]) {
  test(`a Kept cell's Open label says kept on the Front Page, not in the Archive, at ${width}px`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 900 });
    const kept = { signal: 1, hearted: true } as const;
    const single = { ...item, ...kept, item_id: "kept", title: "Kept Item" };
    const storyItem = (id: string, title: string, story: string) =>
      ({ ...item, item_id: id, title, story_id: story }) as Item;
    const story = (id: string, size: "M" | "L") => ({
      story_id: id,
      source_count: 2,
      order_key: size === "L" ? 0.9 : 0.8,
      size,
      items: [
        { ...storyItem(`${id}-lead`, `Kept ${size} Lead`, id), ...kept, size },
        storyItem(`${id}-other`, `Other ${size} coverage`, id),
      ],
    });
    await openApp(page, {
      items: [single],
      stories: [story("kept-l", "L"), story("kept-m", "M")],
      archive: [single],
    });
    // The Open control, a button or, for an external Item, a link.
    const open = (scope: string, title: string) => {
      const name = new RegExp(`^Open ${title}\\b`);
      const cell = page.locator(scope);
      return cell
        .getByRole("button", { name })
        .or(cell.getByRole("link", { name }))
        .first();
    };
    await expect(
      open('[data-item-id="kept"]', "Kept Item"),
    ).toHaveAccessibleName(/, kept\b/);
    for (const size of ["L", "M"])
      await expect(
        open(
          `[data-story-id="kept-${size.toLowerCase()}"]`,
          `Kept ${size} Lead`,
        ),
      ).toHaveAccessibleName(/, kept\b/);

    await page.keyboard.press("g");
    await page.keyboard.press("r");
    const archived = open('[data-item-id="kept"]', "Kept Item");
    await expect(archived).toBeVisible();
    await expect(archived).toHaveAccessibleName("Open Kept Item");
    // Its end counts Items, a glossary noun, in capitals.
    await expect(page.locator(".end-of-feed p")).toHaveText(
      "1 Item. Nothing here expires.",
    );
  });
}
