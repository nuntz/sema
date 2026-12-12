import { compactHeaderMaxWidth, wideReaderMinWidth } from "../src/viewport";
import { itemCounts, scopeNameFit, stubGridAPI } from "./grid-header";
import { expect, type Page, test } from "./test";

// The desktop grid header gives up space in a fixed order until every control
// fits (#192): while Search is open the order, Window and Unread controls
// leave, then the Scope's name shrinks to 10 characters, then the theme
// toggle, Archive and Feeds & settings move into More.

const feedTitle = "The Verge — Technology";
const longTag = "infrastructure-and-observability";

const feeds = [
  {
    feed_id: "verge",
    title: feedTitle,
    url: "https://example.com/feed",
    connector: "rss",
    tags: [longTag],
    item_count: 120,
  },
  {
    feed_id: "other",
    title: "Other",
    url: "https://example.org/feed",
    connector: "rss",
    tags: [longTag],
    item_count: 4,
  },
];

const item = (id: string, feedID: string) => ({
  item_id: id,
  feed_id: feedID,
  feed_title: feedID === "verge" ? feedTitle : "Other",
  connector: "rss",
  url: `https://example.com/${id}`,
  title: id,
  summary: `Summary of ${id}`,
  summary_source: "feed",
  published_ts: "2026-09-01T12:00:00Z",
  fetched_ts: "2026-09-07T08:00:00Z",
  has_body: false,
  extract_quality: 0.8,
  score: 0.5,
  size: "M",
  read: false,
  signal: 0,
  hearted: false,
});

const scopes = {
  "a Feed Scope": { feed_pref: "verge" },
  "a Tag Scope": { tag_pref: longTag },
  "no Scope": {},
} as const;

async function openGrid(
  page: Page,
  profile: (typeof scopes)[keyof typeof scopes],
) {
  await stubGridAPI(page, {
    profile,
    feeds: () => feeds,
    counts: () => itemCounts(feeds),
    items: () => [item("Verge one", "verge"), item("Other one", "other")],
  });
  await page.goto("/");
  await expect(page.locator(".grid-scroll")).toBeVisible();
}

/** Where the header's controls sit: those reaching past the viewport, how far
 * the header has scrolled, and where the brand starts. */
function headerRow(page: Page, width: number) {
  return page.locator(".app-header").evaluate(async (header, width) => {
    await document.fonts.ready;
    const outside = [
      ...header.querySelectorAll<HTMLElement>("button, input, [role=switch]"),
    ]
      .filter((control) => {
        const box = control.getBoundingClientRect();
        return (
          box.width > 0 &&
          getComputedStyle(control).visibility !== "hidden" &&
          (box.left < -0.5 || box.right > width + 0.5)
        );
      })
      .map(
        (control) => control.getAttribute("aria-label") || control.textContent,
      );
    const brand = header.querySelector(".app-header__brand");
    return {
      outside,
      scrolled: header.scrollLeft,
      brandLeft: brand?.getBoundingClientRect().left,
    };
  }, width);
}

const settled = { outside: [], scrolled: 0, brandLeft: 20 };

for (const width of [
  compactHeaderMaxWidth,
  compactHeaderMaxWidth + 40,
  compactHeaderMaxWidth + 100,
  compactHeaderMaxWidth + 240,
]) {
  for (const [name, profile] of Object.entries(scopes)) {
    test(`every control stays on screen with ${name}, Search closed and open, at ${width}px`, async ({
      page,
    }) => {
      await page.setViewportSize({ width, height: 800 });
      await openGrid(page, profile);
      const header = page.locator(".app-header");
      const scoped = name !== "no Scope";
      if (scoped)
        await expect(
          header.getByRole("button", { name: "Show all feeds" }),
        ).toBeVisible();
      await expect.poll(() => headerRow(page, width)).toEqual(settled);
      if (scoped)
        await expect
          .poll(async () => (await scopeNameFit(page, width)).nameShown)
          .toBeGreaterThanOrEqual(10);

      await header.getByRole("button", { name: "Search", exact: true }).click();
      await expect(
        header.getByRole("searchbox", { name: "Search live and Kept Items" }),
      ).toBeFocused();
      await expect.poll(() => headerRow(page, width)).toEqual(settled);
      if (scoped)
        await expect
          .poll(async () => (await scopeNameFit(page, width)).nameShown)
          .toBeGreaterThanOrEqual(10);
    });
  }
}

test("the Scope's name takes the free room in a wide header", async ({
  page,
}) => {
  const width = wideReaderMinWidth + 80;
  await page.setViewportSize({ width, height: 800 });
  await openGrid(page, scopes["a Feed Scope"]);
  await expect(page.locator(".active-tag-chip .tag-chip-name")).toHaveText(
    feedTitle,
  );
  await expect
    .poll(async () => (await scopeNameFit(page, width)).nameShown)
    .toBe([...feedTitle].length);
});

const moveable = {
  theme: /^Theme: /,
  archive: "Archive",
  settings: "Feeds & settings",
} as const;

/** Which of the theme toggle, Archive and Feeds & settings the header row
 * shows, and which rows the More menu lists, with their keys and heights. */
async function moreState(page: Page) {
  const header = page.locator(".app-header");
  const inRow: string[] = [];
  for (const [name, label] of Object.entries(moveable))
    if (
      await header
        .getByRole("button", { name: label, exact: true })
        .and(header.locator(".header-icon-button"))
        .isVisible()
    )
      inRow.push(name);
  return {
    inRow,
    more: await header.getByRole("button", { name: "More" }).isVisible(),
  };
}

function menuRows(page: Page) {
  return page.getByRole("menu", { name: "More options" }).evaluate((menu) =>
    [...menu.querySelectorAll<HTMLElement>("[role^=menuitem]")].map((row) => {
      const keys = row.querySelector("kbd");
      return {
        name: row.getAttribute("aria-label")?.split(" — ")[0],
        keys: keys?.getClientRects().length ? keys.textContent : null,
        height: row.getBoundingClientRect().height,
      };
    }),
  );
}

for (const touch of [false, true]) {
  test.describe(`More${touch ? " under a coarse pointer" : ""}`, () => {
    test.use({ hasTouch: touch });

    test("is absent until something moves into it, then lists what moved", async ({
      page,
    }) => {
      const wide = wideReaderMinWidth + 80;
      await page.setViewportSize({ width: wide, height: 800 });
      await openGrid(page, scopes["a Feed Scope"]);
      const header = page.locator(".app-header");
      await expect
        .poll(() => moreState(page))
        .toEqual({ inRow: ["theme", "archive", "settings"], more: false });

      await page.setViewportSize({ width: compactHeaderMaxWidth, height: 800 });
      await expect
        .poll(() => moreState(page))
        .toEqual({ inRow: [], more: true });
      await header.getByRole("button", { name: "More" }).click();
      const height = touch ? 44 : 32;
      await expect
        .poll(() => menuRows(page))
        .toEqual([
          { name: "Theme: system", keys: null, height },
          { name: "Archive", keys: touch ? null : "g → r · Shift+A", height },
          { name: "Feeds & settings", keys: touch ? null : "g → s", height },
        ]);
    });
  });
}

test("the shortcuts of what moved into More keep working", async ({ page }) => {
  await page.setViewportSize({ width: compactHeaderMaxWidth, height: 800 });
  await openGrid(page, scopes["a Feed Scope"]);
  await expect.poll(() => moreState(page)).toEqual({ inRow: [], more: true });

  await page.keyboard.press("Shift+A");
  await expect(
    page.getByRole("button", { name: "Leave the Archive" }),
  ).toBeVisible();
  await page.keyboard.press("Shift+A");
  await expect(
    page.getByRole("switch", { name: "Unread", exact: true }),
  ).toBeVisible();
  await page.keyboard.press("g");
  await page.keyboard.press("r");
  await expect(
    page.getByRole("button", { name: "Leave the Archive" }),
  ).toBeVisible();
  await page.keyboard.press("g");
  await page.keyboard.press("s");
  await expect(page.locator(".feeds-view")).toBeVisible();
});
