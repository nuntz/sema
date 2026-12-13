import { compactHeaderMaxWidth, smallPhoneMaxWidth } from "../src/viewport";
import { scopeNameFit, stubGridAPI } from "./grid-header";
import { markerLime } from "./palette";
import { expect, type Locator, type Page, test } from "./test";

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
  await stubGridAPI(page, {
    profile,
    feeds: () => feeds,
    counts: (url) => {
      // Three-digit counts in each Window a test compares; four with read.
      const windowed = url.searchParams.has("fetched_from");
      return {
        review: windowed
          ? { all: 109, unread: 101 }
          : { all: 1200, unread: 124 },
        other: windowed ? { all: 3, unread: 1 } : { all: 34, unread: 30 },
      };
    },
    items: () => [
      item("Review one", "review", "2026-09-07T08:00:00Z"),
      item("Other one", "other", "2026-09-05T12:00:00Z"),
    ],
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
      "Filter: Front Page, Window: All, With read Items included, 1,234 items",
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
        // At the launch defaults the summary shows no words; a Feed Scope's
        // forced Latest is not named.
        await expect(summary).toHaveText(kind === "Tag" ? "154" : "124");
        await expect
          .poll(() => headerFit(page, width))
          .toMatchObject({ countWhole: true, overflow: [] });
        const fewest = await headerFit(page, width);
        expect(fewest.nameShown).toBeGreaterThanOrEqual(10);
        // The most: Latest (chosen only outside a Feed Scope), Yesterday and
        // read Items shown, with a count as wide as before. Its words take no
        // character from the name.
        const latest = kind === "Tag" ? "Latest · " : "";
        if (kind === "Tag") await page.keyboard.press("t");
        await page.keyboard.press("g");
        await page.keyboard.press("y");
        await expect(summary).toContainText(`${latest}Yesterday`);
        await showRead(page);
        await expect(summary).toHaveText(
          `${latest}Yesterday · With read${kind === "Tag" ? 112 : 109}`,
        );
        await expect.poll(() => headerFit(page, width)).toEqual(fewest);
      });
    }
  }
});

test.describe("the phone filter summary's departures", () => {
  test("names no order under a Feed Scope, which forces Latest", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await openGrid(page, { feed_pref: "review" });
    const summary = page.getByRole("button", { name: /^Filter: / });
    await expect(summary).toHaveText("124");
    await page.keyboard.press("g");
    await page.keyboard.press("y");
    await expect(summary).toHaveText("Yesterday101");
    // The sheet still says why the order is locked.
    await summary.click();
    await expect(
      page
        .getByRole("dialog", { name: "Filter", exact: true })
        .getByText(/^Latest only while scoped to a Feed/),
    ).toBeVisible();
  });

  test("its accessible name holds every word of its visible label", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await openGrid(page);
    const summary = page.getByRole("button", { name: /^Filter: / });
    await expect(summary).toHaveText("154");
    await expect.poll(() => wordsNotInName(summary)).toEqual([]);
    await page.keyboard.press("t");
    await page.keyboard.press("g");
    await page.keyboard.press("t");
    await expect(summary).toHaveText("Latest · Today102");
    await expect.poll(() => wordsNotInName(summary)).toEqual([]);
    await showRead(page);
    await expect(summary).toHaveText("Latest · Today · With read112");
    await expect.poll(() => wordsNotInName(summary)).toEqual([]);
  });
});

test.describe("the phone filter summary under a coarse pointer", () => {
  test.use({ hasTouch: true });

  for (const [kind, profile] of [
    ["Tag", { tag_pref: longTag }],
    ["Feed", { feed_pref: "review" }],
  ] as const)
    for (const width of [320, smallPhoneMaxWidth - 1])
      test(`keeps a whole 44px target beside Search with a ${kind} Scope at ${width}px`, async ({
        page,
      }) => {
        await page.setViewportSize({ width, height: 780 });
        await openGrid(page, profile);
        const summary = page.getByRole("button", { name: /^Filter: / });
        const search = page
          .locator(".app-header")
          .getByRole("button", { name: "Search", exact: true });
        await expect(summary).toBeVisible();
        // Every point of the summary's own box is its target, so a tap on
        // its edge never opens Search, and Search keeps its 44px.
        await expect
          .poll(() => ownTarget(summary))
          .toEqual({ wide: true, tall: true, uncovered: 0 });
        await expect
          .poll(() => ownTarget(search))
          .toEqual({ wide: true, tall: true, uncovered: 0 });
      });
});

/** Whether a tap lands on `control` at every point across its drawn box
 * (`uncovered` counts the points that land elsewhere), and whether that run,
 * and the run down through its centre, reach 44px. */
function ownTarget(control: Locator) {
  return control.evaluate((element) => {
    const box = element.getBoundingClientRect();
    const x = Math.floor(box.left + box.width / 2);
    const y = Math.floor(box.top + box.height / 2);
    const lands = (px: number, py: number) => {
      const hit = document.elementFromPoint(px, py);
      return Boolean(hit && element.contains(hit));
    };
    let across = 0;
    let uncovered = 0;
    for (let px = Math.ceil(box.left); px < box.right - 0.5; px++)
      if (lands(px, y)) across += 1;
      else uncovered += 1;
    let tall = 0;
    for (let py = Math.floor(box.top) - 30; py < box.bottom + 30; py++)
      if (lands(x, py)) tall += 1;
    return { wide: across >= 44, tall: tall >= 44, uncovered };
  });
}

test.describe("the phone filter summary's departure mark", () => {
  test("marks the icon only while a chosen departure is hidden", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 320, height: 780 });
    await openGrid(page, { tag_pref: longTag });
    const summary = page.getByRole("button", { name: /^Filter: / });
    // The launch defaults: nothing departs, so nothing is marked.
    await expect(summary).toHaveText("154");
    await expect.poll(() => departureMark(summary)).toEqual(noMark);
    // Latest, Today and With read yield to the Scope's name at 320px.
    await page.keyboard.press("t");
    await page.keyboard.press("g");
    await page.keyboard.press("t");
    await expect(summary).toContainText("Latest · Today");
    await showRead(page);
    await expect(summary).toContainText("With read");
    await expect
      .poll(() => departureMark(summary))
      .toEqual({ wordsCut: true, marked: true });
    // With room for every word, the mark goes.
    await page.setViewportSize({
      width: compactHeaderMaxWidth - 1,
      height: 780,
    });
    await expect.poll(() => departureMark(summary)).toEqual(noMark);
    await page.setViewportSize({ width: 320, height: 780 });
    await expect
      .poll(() => departureMark(summary))
      .toEqual({ wordsCut: true, marked: true });
  });
});

const noMark = { wordsCut: false, marked: false };

// Whether the summary's label cuts any of its words, and whether a Marker
// Lime mark shows on its icon.
function departureMark(summary: Locator) {
  return summary.evaluate((button, lime) => {
    const label = button.querySelector<HTMLElement>(
      ".header-filter-summary__label",
    );
    const icon = button.querySelector("svg")?.getBoundingClientRect();
    if (!icon) throw new Error("missing the summary's icon");
    const marked = [...button.querySelectorAll<HTMLElement>("*")].some(
      (element) => {
        const box = element.getBoundingClientRect();
        const style = getComputedStyle(element);
        return (
          style.backgroundColor === lime &&
          style.visibility !== "hidden" &&
          Number(style.opacity) > 0 &&
          box.width > 0 &&
          box.left < icon.right &&
          box.right > icon.left &&
          box.top < icon.bottom &&
          box.bottom > icon.top
        );
      },
    );
    const wordsCut = Boolean(label && label.scrollWidth > label.clientWidth);
    return { wordsCut, marked };
  }, markerLime);
}

// The visible label's departures and count that the summary's accessible
// name leaves out.
function wordsNotInName(summary: Locator) {
  return summary.evaluate((button) => {
    const name = button.getAttribute("aria-label") ?? "";
    const label =
      button.querySelector(".header-filter-summary__label")?.textContent ?? "";
    const count = button.querySelector(".scope-count")?.textContent ?? "";
    return [...label.split(" · "), count].filter(
      (words) => words !== "" && !name.includes(words),
    );
  });
}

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
async function headerFit(page: Page, width: number) {
  const fit = await scopeNameFit(page, width);
  const countWhole = await page
    .locator(".app-header .header-filter-summary")
    .evaluate((summary) => {
      const count = summary.querySelector<HTMLElement>(".scope-count");
      if (!count) throw new Error("missing the summary's count");
      const countBox = count.getBoundingClientRect();
      const summaryBox = summary.getBoundingClientRect();
      return (
        count.scrollWidth <= count.clientWidth &&
        countBox.left >= summaryBox.left - 0.5 &&
        countBox.right <= summaryBox.right + 0.5
      );
    });
  return { ...fit, countWhole };
}
