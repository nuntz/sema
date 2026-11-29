import { expect, type Page, test } from "./test";

// The phone filter summary names only what differs from the launch defaults
// (Front Page, All, unread only), and yields its words before the Scope's
// name when the header runs short (#102).

const longFeedTitle = "The Weekly Architecture Review of Long Essays";
const longTag = "architecture";

const feeds = [
  {
    feed_id: "review",
    title: longFeedTitle,
    url: "https://example.com/feed",
    connector: "rss",
    tags: [longTag],
  },
  {
    feed_id: "other",
    title: "Other",
    url: "https://example.org/feed",
    connector: "rss",
    tags: [longTag],
  },
];

const item = (id: string, feedID: string, fetched: string) => ({
  item_id: id,
  feed_id: feedID,
  feed_title: feedID === "review" ? longFeedTitle : "Other",
  connector: "rss",
  url: `https://example.com/${id}`,
  title: id,
  summary: `Summary of ${id}`,
  summary_source: "feed",
  published_ts: "2026-09-01T12:00:00Z",
  fetched_ts: fetched,
  has_body: false,
  extract_quality: 0.8,
  score: 0.5,
  size: "M",
  read: false,
  signal: 0,
  hearted: false,
});

async function openGrid(
  page: Page,
  profile: { order_pref?: string; tag_pref?: string; feed_pref?: string } = {},
) {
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
            order_pref: profile.order_pref ?? "interest",
            tag_pref: profile.tag_pref ?? "",
            feed_pref: profile.feed_pref ?? "",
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
    if (url.pathname === "/api/feeds/counts") {
      // Three-digit counts in each Window a test compares; four with read.
      const windowed = url.searchParams.has("fetched_from");
      return route.fulfill({
        json: {
          feeds: {
            review: windowed
              ? { all: 109, unread: 101 }
              : { all: 1200, unread: 124 },
            other: windowed ? { all: 3, unread: 1 } : { all: 34, unread: 30 },
          },
        },
      });
    }
    if (url.pathname === "/api/items" || url.pathname === "/api/stories")
      return route.fulfill({
        json:
          url.pathname === "/api/stories"
            ? { stories: [] }
            : {
                items: [
                  item("Review one", "review", "2026-09-07T08:00:00Z"),
                  item("Other one", "other", "2026-09-05T12:00:00Z"),
                ],
                next_cursor: null,
              },
      });
    return route.fulfill({ json: {} });
  });
  await page.goto("/");
  await expect(page.locator(".grid-scroll")).toBeVisible();
}

test.use({ timezoneId: "America/Vancouver" });

test.describe("the phone filter summary", () => {
  test("names only the choices that differ from the launch defaults", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await openGrid(page);
    const summary = page.getByRole("button", { name: /^Filter: / });
    // Front Page, All and unread only: the icon and the count, no words.
    await expect(summary).toHaveText("154");
    await expect(summary).toHaveAccessibleName(
      "Filter: Front Page, Window: All, Unread only, 154 items",
    );
    await page.keyboard.press("t");
    await expect(summary).toHaveText("Latest154");
    await page.keyboard.press("g");
    await page.keyboard.press("t");
    await expect(summary).toHaveText("Latest · Today102");
    await page.keyboard.press("t");
    await expect(summary).toHaveText("Today102");
    await page.keyboard.press("g");
    await page.keyboard.press("a");
    await expect(summary).toHaveText("154");
    await showRead(page);
    await expect(summary).toHaveText("With read1,234");
    await expect(summary).toHaveAccessibleName(
      "Filter: Front Page, Window: All, All items, 1,234 items",
    );
  });

  for (const [kind, profile, name] of [
    ["Tag", { tag_pref: longTag }, longTag],
    ["long Feed", { feed_pref: "review" }, longFeedTitle],
  ] as const) {
    for (const width of [320, 360, 390]) {
      test(`keeps 10 characters of a ${kind} Scope's name at ${width}px`, async ({
        page,
      }) => {
        await page.setViewportSize({ width, height: 780 });
        await openGrid(page, profile);
        await expect(
          page.locator(".active-tag-chip .tag-chip-name"),
        ).toHaveText(name);
        const summary = page.getByRole("button", { name: /^Filter: / });
        // The fewest words the summary can show: none for a Tag Scope, and
        // Latest for a Feed Scope, which locks the order.
        await expect(summary).toHaveText(kind === "Tag" ? "154" : "Latest124");
        await expect
          .poll(() => headerFit(page, width))
          .toMatchObject({ countWhole: true, overflow: [] });
        const fewest = await headerFit(page, width);
        expect(fewest.nameShown).toBeGreaterThanOrEqual(10);
        // The most: Latest, Yesterday and read Items shown, with a count as
        // wide as before. Its words take no character from the name.
        if (kind === "Tag") await page.keyboard.press("t");
        await page.keyboard.press("g");
        await page.keyboard.press("y");
        await expect(summary).toContainText("Latest · Yesterday");
        await showRead(page);
        await expect(summary).toHaveText(
          `Latest · Yesterday · With read${kind === "Tag" ? 112 : 109}`,
        );
        await expect.poll(() => headerFit(page, width)).toEqual(fewest);
      });
    }
  }
});

// Turns Unread off from the filter sheet; the `a` key is ignored while the
// grid reloads after an order or Window change.
async function showRead(page: Page) {
  await page.getByRole("button", { name: /^Filter: / }).click();
  const sheet = page.getByRole("dialog", { name: "Filter", exact: true });
  await sheet.getByRole("switch", { name: "Unread only" }).click();
  await sheet.getByRole("button", { name: "Close filter" }).click();
  await expect(sheet).toHaveCount(0);
}

// What a phone user sees of the scoped header: how many characters of the
// Scope's name show, whether the summary's count shows whole, and what leaves
// the header row.
function headerFit(page: Page, width: number) {
  return page.evaluate(async (width) => {
    await document.fonts.ready;
    const name = document.querySelector<HTMLElement>(
      ".app-header .active-tag-chip .tag-chip-name",
    );
    const summary = document.querySelector<HTMLElement>(
      ".app-header .header-filter-summary",
    );
    const count = summary?.querySelector<HTMLElement>(".scope-count");
    const text = name?.firstChild;
    if (!name || !summary || !count || !(text instanceof Text))
      throw new Error("missing the Scope's name or the summary");
    const nameCut = name.scrollWidth > name.clientWidth;
    const ellipsis = document.createElement("span");
    ellipsis.textContent = "…";
    ellipsis.style.cssText = `position:absolute;font:${getComputedStyle(name).font}`;
    document.body.append(ellipsis);
    const ellipsisWidth = ellipsis.getBoundingClientRect().width;
    ellipsis.remove();
    const limit =
      name.getBoundingClientRect().right - (nameCut ? ellipsisWidth : 0) + 0.5;
    const range = document.createRange();
    let nameShown = 0;
    while (nameShown < text.length) {
      range.setStart(text, nameShown);
      range.setEnd(text, nameShown + 1);
      if (range.getBoundingClientRect().right > limit) break;
      nameShown += 1;
    }
    const overflow = [
      ...document.querySelectorAll<HTMLElement>(".app-header *"),
    ]
      .filter((element) => {
        const box = element.getBoundingClientRect();
        return (
          box.width > 0 &&
          getComputedStyle(element).visibility !== "hidden" &&
          (box.left < -0.5 || box.right > width + 0.5)
        );
      })
      .map((element) => String(element.className) || element.tagName);
    if (document.documentElement.scrollWidth > width) overflow.push("page");
    const countBox = count.getBoundingClientRect();
    const summaryBox = summary.getBoundingClientRect();
    return {
      nameShown,
      countWhole:
        count.scrollWidth <= count.clientWidth &&
        countBox.left >= summaryBox.left - 0.5 &&
        countBox.right <= summaryBox.right + 0.5,
      overflow,
    };
  }, width);
}
