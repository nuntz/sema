import { animationsFinished } from "./animations";
import { paintedTextContrast, textContrast } from "./contrast";
import { stubGridAPI } from "./grid-header";
import { openFixtureReader, openReader } from "./reader";
import { expect, type Locator, type Page, test } from "./test";

// The quietest ink (`--fg-quaternary`, DESIGN's `print-faint` and
// `paper-ink-faint`) sets small bookkeeping text, so it reaches WCAG 1.4.3's
// 4.5:1 on every surface that text sits on, in both themes (#165). Settings
// has its own check (settings-controls.e2e.ts, #162).

const smallTextContrast = 4.5;

const feeds = ["daily", "wire"].map((id) => ({
  feed_id: id,
  title: id === "daily" ? "Daily" : "Wire",
  url: `https://example.com/${id}`,
  connector: "rss",
  tags: ["design"],
}));

const item = (id: string, extra: object = {}) => ({
  item_id: id,
  feed_id: "daily",
  feed_title: "Daily",
  connector: "rss",
  url: `https://example.com/${id}`,
  title: `Item ${id}`,
  summary: `Summary of ${id}`,
  summary_source: "feed",
  published_ts: "2026-09-07T21:00:00Z",
  fetched_ts: "2026-09-07T21:00:00Z",
  has_body: false,
  extract_quality: 0.8,
  score: 0.5,
  size: "M",
  read: false,
  signal: 0,
  hearted: false,
  ...extra,
});

/** A Story with more Headlines than its card shows. Its Lead is Buried, which
 * gives the card the darkest surface a cell takes on paper. */
const story = {
  story_id: "story",
  source_count: 2,
  order_key: 1,
  size: "L",
  items: Array.from({ length: 8 }, (_, index) =>
    item(`story-${index}`, {
      story_id: "story",
      size: "L",
      signal: index === 0 ? -1 : 0,
      ...(index % 2 ? { feed_id: "wire", feed_title: "Wire" } : {}),
    }),
  ),
};

/** The live grid, holding `story` and one Item, or nothing when `empty`. */
async function openApp(page: Page, { empty = false } = {}) {
  const unread = empty ? 0 : 9;
  await stubGridAPI(page, {
    feeds: () => feeds,
    counts: () => ({ daily: { all: 9, unread }, wire: { all: 9, unread } }),
    items: () => (empty ? [] : [item("grid")]),
    answer: async (_request, url, route) => {
      if (url.pathname === "/api/stories") {
        await route.fulfill({ json: { stories: empty ? [] : [story] } });
        return true;
      }
      if (url.pathname === "/api/search") {
        await route.fulfill({
          json: {
            matches: { window: [item("match")], archive: [] },
            related: { window: [], archive: [] },
            semantic_available: true,
          },
        });
        return true;
      }
      if (url.pathname.endsWith("/similar")) {
        await route.fulfill({ json: { items: [item("near")] } });
        return true;
      }
      return false;
    },
  });
  await page.goto("/");
}

/** Checks each named text once the page has stopped moving, since a fade
 * lowers its contrast on the way in. */
async function expectReadable(
  page: Page,
  texts: Record<string, Locator>,
  measure = textContrast,
) {
  for (const locator of Object.values(texts))
    await expect(locator).toBeVisible();
  await animationsFinished(page.locator("html"), { subtree: true });
  for (const [name, locator] of Object.entries(texts))
    expect
      .soft(await measure(locator), name)
      .toBeGreaterThanOrEqual(smallTextContrast);
}

for (const theme of ["dark", "light"] as const)
  test.describe(`the quiet ink reads in the ${theme} theme`, () => {
    test.beforeEach(({ page }) => page.emulateMedia({ colorScheme: theme }));

    test("on the Scope controls, a Story and the action sheet", async ({
      page,
    }) => {
      await page.setViewportSize({ width: 1440, height: 900 });
      await openApp(page);
      const card = page.locator('[data-story-id="story"]');
      await expectReadable(page, {
        "the Scope cell": page.locator(".scope-cell__meta"),
        "a Buried Story's count of more Headlines": card.getByRole("button", {
          name: /^\+\d+ more$/,
        }),
      });

      await card.locator(".story-lead").focus();
      await page.keyboard.press("Shift+F10");
      const sheet = page.getByRole("dialog", {
        name: "Actions for Item story-0",
      });
      await expectReadable(page, {
        "the action sheet's feed line": sheet.locator("header > span"),
      });
      await page.keyboard.press("Escape");
      await expect(sheet).toHaveCount(0);

      await page.keyboard.press("#");
      await page.getByRole("option", { name: /^design/ }).hover();
      const picker = page.locator(".grid-tag-menu");
      await expectReadable(page, {
        "the Scope picker's heading": picker
          .locator(".grid-scope-heading")
          .first(),
      });
      // The highlight is a wash, so what it paints is measured.
      await expectReadable(
        page,
        {
          "a highlighted option's count": picker.locator(".highlighted small"),
        },
        paintedTextContrast,
      );
    });

    test("on an empty grid's key hint", async ({ page }) => {
      await openApp(page, { empty: true });
      await page.keyboard.press("#");
      await page.getByRole("option", { name: /^design/ }).click();
      await expect(
        page.getByRole("heading", { name: "End of #design" }),
      ).toBeVisible();
      await expectReadable(page, {
        "the key hint": page.locator(".empty-key").first(),
      });
    });

    test("in Search and Similar", async ({ page }) => {
      await page.setViewportSize({ width: 1440, height: 900 });
      await openApp(page);
      await expect(page.locator('[data-item-id="grid"]')).toBeVisible();
      await page.keyboard.press("/");
      // Search sets no text in the page's quiet ink: its quietest is the
      // field's hint, in the header chrome's ink.
      await expectReadable(page, {
        "Search's Esc hint": page.locator(".search-field kbd"),
      });
      await page.keyboard.type("topic");
      await expect(page.locator('[data-search-id="match"]')).toBeVisible();
      await page.keyboard.press("ArrowDown");
      await page.keyboard.press("r");
      const similar = page.getByRole("dialog", { name: /^Similar/ });
      await expect(similar.locator('[data-similar-id="near"]')).toBeVisible();
      await expectReadable(page, {
        "Similar's label": similar.locator("header small"),
      });
    });

    test("in the reader and its More sheet", async ({ page }) => {
      await openFixtureReader(page);
      const reader = openReader(page);
      await expectReadable(page, {
        "the kicker": reader.locator(".article-kicker"),
        "the next footer": reader.locator(".article-next > span"),
      });
      // The phone hides the kicker and holds the More sheet.
      await page.setViewportSize({ width: 390, height: 844 });
      await reader.getByRole("button", { name: "More actions" }).click();
      // The sheet is page material over its scrim, darker than the page.
      await expectReadable(
        page,
        {
          "the More sheet's feed line": page.locator(
            ".reader-action-sheet header > span",
          ),
        },
        paintedTextContrast,
      );
    });

    // The source lines' ink reached the letters of the badge beside them,
    // which sit on the badge's own fill.
    for (const [name, params, line] of [
      ["video", "media=video", ".video-channel-line"],
      ["Reddit", "reddit=image", ".reddit-source-line"],
    ])
      test(`on a ${name} Item's source line`, async ({ page }) => {
        await openFixtureReader(page, { params });
        const source = openReader(page).locator(line);
        await expectReadable(page, {
          "the source line": source.locator(":scope > span:not(.source-badge)"),
        });
        await expectReadable(
          page,
          {
            "the badge's letters": source.locator(".source-badge-fallback"),
          },
          paintedTextContrast,
        );
      });
  });
