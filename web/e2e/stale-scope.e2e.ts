import { expect, type Page, test } from "./test";

// A remembered Scope lapses when its Tag or Feed is gone (GLOSSARY › Scope,
// #103): the grid opens unscoped and the profile is patched to forget it.

const feeds = [
  {
    feed_id: "daily",
    title: "Daily",
    url: "https://example.com/feed",
    connector: "rss",
    tags: ["design"],
    muted: false,
    status: "ok",
    item_count: 2,
  },
  {
    feed_id: "other",
    title: "Other",
    url: "https://example.org/feed",
    connector: "rss",
    tags: ["design"],
    muted: false,
    status: "ok",
    item_count: 1,
  },
];

const item = (id: string, feedID: string) => ({
  item_id: id,
  feed_id: feedID,
  feed_title: feedID === "daily" ? "Daily" : "Other",
  connector: "rss",
  url: `https://example.com/${id}`,
  title: id,
  summary: `Summary of ${id}`,
  summary_source: "feed",
  published_ts: "2026-09-01T12:00:00Z",
  fetched_ts: "2026-09-07T07:00:00Z",
  has_body: false,
  extract_quality: 0.8,
  score: 0.5,
  size: "M",
  read: false,
  signal: 0,
  hearted: false,
});

interface Stub {
  patches: Record<string, unknown>[];
  itemRequests: URL[];
}

async function openGrid(
  page: Page,
  remembered: { feed_pref?: string; tag_pref?: string },
  // Holds the Feed list until it settles, to show what loads without it.
  feedList?: Promise<void>,
): Promise<Stub> {
  await page.clock.install({ time: new Date("2026-09-08T02:00:00Z") });
  await page.addInitScript(() => localStorage.setItem("sema.signed-in", "1"));
  const stub: Stub = { patches: [], itemRequests: [] };
  let current = feeds.map((feed) => ({ ...feed }));
  await page.route("**/api/**", async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (!url.pathname.startsWith("/api/")) return route.continue();
    if (url.pathname === "/api/me" && request.method() === "PATCH") {
      stub.patches.push(request.postDataJSON());
      return route.fulfill({ status: 204 });
    }
    if (
      request.method() === "DELETE" &&
      url.pathname.startsWith("/api/feeds/")
    ) {
      const id = url.pathname.split("/")[3];
      current = current.filter((feed) => feed.feed_id !== id);
      return route.fulfill({ status: 204 });
    }
    if (request.method() !== "GET") return route.fulfill({ status: 204 });
    if (url.pathname === "/api/me")
      return route.fulfill({
        json: {
          profile: {
            email: "reader@example.com",
            created_at: "2026-09-01T00:00:00Z",
            order_pref: "interest",
            tag_pref: remembered.tag_pref ?? "",
            feed_pref: remembered.feed_pref ?? "",
            heart_count: 0,
          },
          heart_count: 0,
          signal_count: 0,
          model: {
            explicit_count: 0,
            liked_count: 0,
            disliked_count: 0,
            implicit_count: 0,
          },
        },
      });
    if (url.pathname === "/api/feeds") {
      await feedList;
      return route.fulfill({ json: { feeds: current } });
    }
    if (url.pathname === "/api/feeds/counts")
      return route.fulfill({
        json: {
          feeds: Object.fromEntries(
            current.map((feed) => [
              feed.feed_id,
              { all: feed.item_count, unread: feed.item_count },
            ]),
          ),
        },
      });
    if (url.pathname === "/api/items" || url.pathname === "/api/stories") {
      stub.itemRequests.push(url);
      const scopedFeed = url.searchParams.get("feed");
      const selected = [
        item("Daily one", "daily"),
        item("Daily two", "daily"),
        item("Other one", "other"),
      ].filter(
        (candidate) =>
          current.some((feed) => feed.feed_id === candidate.feed_id) &&
          (!scopedFeed || candidate.feed_id === scopedFeed),
      );
      return route.fulfill({
        json:
          url.pathname === "/api/stories"
            ? { stories: [] }
            : { items: selected, next_cursor: null },
      });
    }
    return route.fulfill({ json: {} });
  });
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto("/");
  if (!feedList) await expect(page.locator(".grid-scroll")).toBeVisible();
  return stub;
}

// What an unscoped grid shows: the Scope cell names the Window, every Feed's
// Items load, and the order is the user's own, not locked to Latest.
async function expectUnscoped(page: Page, stub: Stub) {
  const scopeCell = page.locator(".scope-cell");
  await expect(scopeCell).toContainText("All");
  await expect(scopeCell).toContainText("3 unread items");
  await expect(page.getByText("Other one", { exact: true })).toBeVisible();
  const frontPage = page
    .getByRole("radiogroup", { name: "Item order" })
    .getByRole("radio", { name: "Front Page" });
  await expect(frontPage).toBeEnabled();
  await expect(frontPage).toHaveAttribute("aria-checked", "true");
  const last = stub.itemRequests.at(-1);
  expect(last?.searchParams.has("feed")).toBe(false);
  expect(last?.searchParams.has("tag")).toBe(false);
}

test.use({ timezoneId: "America/Vancouver" });

test.describe("a stale remembered Scope", () => {
  test("a remembered Feed Scope that matches no Feed is dropped and forgotten", async ({
    page,
  }) => {
    const stub = await openGrid(page, { feed_pref: "gone-feed" });
    await expectUnscoped(page, stub);
    await expect(page.getByText("gone-feed")).toHaveCount(0);
    await expect(page.getByText(/^0 unread items/)).toHaveCount(0);
    await expect.poll(() => stub.patches).toContainEqual({ feed_pref: "" });
  });

  // Startup asks for the grid and the Feed list together once the profile is
  // in, so the remembered Scope may paint briefly before it lapses.
  test("the grid loads while the Feed list is on its way, then a stale Scope lapses", async ({
    page,
  }) => {
    let release = () => {};
    const feedList = new Promise<void>((resolve) => {
      release = resolve;
    });
    const stub = await openGrid(page, { feed_pref: "gone-feed" }, feedList);
    await expect
      .poll(() => stub.itemRequests.map((url) => url.searchParams.get("feed")))
      .toContain("gone-feed");
    expect(stub.patches).toEqual([]);
    release();
    await expectUnscoped(page, stub);
    await expect(page.getByText("gone-feed")).toHaveCount(0);
    await expect(page.getByText(/^0 unread items/)).toHaveCount(0);
    await expect.poll(() => stub.patches).toContainEqual({ feed_pref: "" });
  });

  test("a remembered Tag Scope that no Feed carries is dropped and forgotten", async ({
    page,
  }) => {
    const stub = await openGrid(page, { tag_pref: "retired" });
    await expectUnscoped(page, stub);
    await expect(page.getByText("#retired")).toHaveCount(0);
    await expect.poll(() => stub.patches).toContainEqual({ tag_pref: "" });
  });

  test("a remembered Scope that still matches is kept and not patched", async ({
    page,
  }) => {
    const stub = await openGrid(page, { feed_pref: "daily" });
    await expect(page.locator(".scope-cell")).toContainText("Daily");
    await expect(
      page
        .getByRole("radiogroup", { name: "Item order" })
        .getByRole("radio", { name: "Front Page" }),
    ).toBeDisabled();
    await expect(page.getByText("Daily two", { exact: true })).toBeVisible();
    expect(stub.patches).toEqual([]);
  });

  test("removing the Feed that is the Scope leaves the grid unscoped", async ({
    page,
  }) => {
    const stub = await openGrid(page, { feed_pref: "daily" });
    await expect(page.locator(".scope-cell")).toContainText("Daily");
    await page.keyboard.press("g");
    await page.keyboard.press("s");
    await page.locator(".feed-manage-row").filter({ hasText: "Daily" }).click();
    const drawer = page.getByRole("dialog");
    await drawer
      .getByRole("button", { name: "Remove feed", exact: true })
      .click();
    await drawer.getByRole("button", { name: "Remove", exact: true }).click();
    await expect(page.locator(".feed-undo")).toContainText("Feed removed");
    await page.getByRole("link", { name: "Sema — back to top" }).click();

    const scopeCell = page.locator(".scope-cell");
    await expect(scopeCell).toContainText("All");
    await expect(scopeCell).toContainText("1 unread item");
    await expect(page.getByText("Other one", { exact: true })).toBeVisible();
    await expect(
      page
        .getByRole("radiogroup", { name: "Item order" })
        .getByRole("radio", { name: "Front Page" }),
    ).toBeEnabled();
    await expect.poll(() => stub.patches).toContainEqual({ feed_pref: "" });
    expect(stub.itemRequests.at(-1)?.searchParams.has("feed")).toBe(false);
  });
});
