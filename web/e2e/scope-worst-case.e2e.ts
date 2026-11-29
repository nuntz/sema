import { expect, type Locator, type Page, test } from "./test";

// The header and its Scope controls against worst-case data (#114): counts in
// the tens of thousands, an emoji at the start of a Feed title, and a
// right-to-left Feed title too long for the Scope chip.

const ARABIC_TITLE =
  "النشرة اليومية للأخبار التقنية والعلمية من حول العالم العربي";

const feeds = [
  {
    feed_id: "rust",
    title: "🦀 Rust Weekly",
    url: "https://rust.example.com/feed",
    connector: "rss",
    tags: ["design"],
    muted: false,
    status: "ok",
    item_count: 80_000,
  },
  {
    feed_id: "arabic",
    title: ARABIC_TITLE,
    url: "https://arabic.example.com/feed",
    connector: "rss",
    tags: ["design"],
    muted: false,
    status: "ok",
    item_count: 729,
  },
];

const item = (id: string, feed: (typeof feeds)[number]) => ({
  item_id: id,
  feed_id: feed.feed_id,
  feed_title: feed.title,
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

async function openGrid(page: Page, width: number, feedPref = "") {
  await page.clock.install({ time: new Date("2026-09-08T02:00:00Z") });
  await page.addInitScript(() => localStorage.setItem("sema.signed-in", "1"));
  await page.route("**/api/**", async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (!url.pathname.startsWith("/api/")) return route.continue();
    if (request.method() !== "GET") return route.fulfill({ status: 204 });
    if (url.pathname === "/api/me")
      return route.fulfill({
        json: {
          profile: {
            email: "reader@example.com",
            created_at: "2026-09-01T00:00:00Z",
            order_pref: "chrono",
            tag_pref: "",
            feed_pref: feedPref,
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
    if (url.pathname === "/api/feeds")
      return route.fulfill({ json: { feeds } });
    if (url.pathname === "/api/feeds/counts")
      return route.fulfill({
        json: {
          feeds: Object.fromEntries(
            feeds.map((feed) => [
              feed.feed_id,
              { all: feed.item_count, unread: feed.item_count },
            ]),
          ),
        },
      });
    if (url.pathname === "/api/items" || url.pathname === "/api/stories") {
      const scopedFeed = url.searchParams.get("feed");
      const selected = [
        item("Rust item", feeds[0]),
        item("Arabic item", feeds[1]),
      ].filter((candidate) => !scopedFeed || candidate.feed_id === scopedFeed);
      return route.fulfill({
        json:
          url.pathname === "/api/stories"
            ? { stories: [] }
            : { items: selected, next_cursor: null },
      });
    }
    return route.fulfill({ json: {} });
  });
  await page.setViewportSize({ width, height: 844 });
  await page.goto("/");
  await expect(page.locator(".grid-scroll")).toBeVisible();
}

// Whether the first character of an element's text, in logical order, is laid
// out inside the element's box, and whether the text overflows that box.
const textStart = (element: Locator) =>
  element.evaluate((box) => {
    const text = document
      .createTreeWalker(box, NodeFilter.SHOW_TEXT)
      .nextNode() as Text;
    const range = document.createRange();
    range.setStart(text, 0);
    range.setEnd(text, 1);
    const first = range.getBoundingClientRect();
    const bounds = box.getBoundingClientRect();
    return {
      overflows: box.scrollWidth > box.clientWidth,
      visible:
        first.left >= bounds.left - 0.5 && first.right <= bounds.right + 0.5,
    };
  });

test.use({ timezoneId: "America/Vancouver" });

test.describe("the header against worst-case data", () => {
  test("Tag strip and picker counts read like the header's", async ({
    page,
  }) => {
    await openGrid(page, 390);
    await expect(
      page.locator(".header-filter-summary .scope-count"),
    ).toHaveText("80,729");
    const chip = page.getByRole("button", {
      name: "Scope to #design, 80,729 items",
      exact: true,
    });
    await expect(chip.locator("small")).toHaveText("80,729");

    await page
      .getByRole("button", { name: "Scope to a tag or feed", exact: true })
      .click();
    // Every Feed carries a Tag, so there is no "untagged" option.
    await expect(page.getByRole("option")).toHaveText([
      "design80,729",
      /Rust Weekly80,000$/,
      /729$/,
    ]);
    await expect(
      page.getByRole("option", { name: /^design/ }).locator("small"),
    ).toHaveAttribute("title", "80,729 unread items");
  });

  for (const width of [1280, 390]) {
    test(`an Arabic Feed title in the Scope chip keeps its start visible at ${width}px`, async ({
      page,
    }) => {
      await openGrid(page, width, "arabic");
      const name = page.locator(".active-tag-chip .tag-chip-name");
      await expect(name).toHaveText(ARABIC_TITLE);
      // The title is cut at its logical end, the left, not at its start.
      await expect
        .poll(() => textStart(name))
        .toEqual({
          overflows: true,
          visible: true,
        });
    });
  }

  test("an emoji Feed title badges with whole characters", async ({ page }) => {
    await openGrid(page, 1280, "rust");
    await expect(
      page.locator(".active-tag-chip .source-badge-fallback"),
    ).toHaveText("🦀R");
    await expect(
      page.locator('[data-item-id="Rust item"] .source-badge-fallback'),
    ).toHaveText("🦀R");
  });
});
