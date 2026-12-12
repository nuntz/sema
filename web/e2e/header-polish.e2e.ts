import { textContrast } from "./contrast";
import { itemCounts, type Profile, stubGridAPI } from "./grid-header";
import { expect, type Locator, type Page, test } from "./test";

// Header polish (#197): the locked order, the segments' Tooltips, the Scope
// trigger's glyph, the empty picker's copy and the press state under touch.

const feed = (id: string, title: string, tags: string[], muted = false) => ({
  feed_id: id,
  title,
  url: `https://example.com/${id}/feed`,
  connector: "rss",
  tags,
  muted,
  status: "ok",
  item_count: 1,
});

const twoFeeds = [
  feed("daily", "Daily", ["design"]),
  feed("wire", "Wire", ["tech"]),
];

const item = (id: string, feedID: string) => ({
  item_id: id,
  feed_id: feedID,
  feed_title: feedID === "daily" ? "Daily" : "Wire",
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

/** Opens the live grid at `width` over `feeds`, remembering `profile`. */
async function openGrid(
  page: Page,
  width: number,
  {
    profile = {},
    feeds = twoFeeds,
  }: { profile?: Profile; feeds?: unknown[] } = {},
) {
  const listed = feeds as ReturnType<typeof feed>[];
  await stubGridAPI(page, {
    profile,
    feeds: () => listed,
    counts: () => itemCounts(listed),
    items: (url) => {
      const scoped = url.searchParams.get("feed");
      return listed
        .filter((one) => !one.muted && (!scoped || one.feed_id === scoped))
        .map((one) => item(`${one.title} one`, one.feed_id));
    },
  });
  await page.setViewportSize({ width, height: 800 });
  await page.goto("/");
  await expect(page.locator(".app-header")).toBeVisible();
}

const radio = (page: Page, name: string) =>
  page.getByRole("radio", { name, exact: true });

/** A segment's label: its first child, before any Tooltip it draws. */
const label = (segment: Locator) => segment.locator(":scope > span").first();

/** What a segment looks like: its label's contrast on the header, every
 * opacity applied, and the fill its active look paints behind it. */
const segmentLook = async (segment: Locator) => ({
  contrast: Math.round((await textContrast(label(segment))) * 100) / 100,
  fill: await segment.evaluate(
    (element) => getComputedStyle(element, "::before").backgroundColor,
  ),
});

const lockReason = "Latest only while scoped to a Feed";

test.describe("a Feed Scope's locked order at 1280px", () => {
  test("keeps Latest's active look and dims only Front Page", async ({
    page,
  }) => {
    await openGrid(page, 1280, { profile: { order_pref: "chrono" } });
    const latest = radio(page, "Latest");
    await expect(latest).toBeChecked();
    const frontPage = radio(page, "Front Page");
    const active = await segmentLook(latest);
    const open = await textContrast(label(frontPage));

    await page.keyboard.press("#");
    await page.getByRole("option", { name: /^Daily/ }).click();
    await expect(frontPage).toBeDisabled();
    await expect(latest).toBeChecked();
    await expect.poll(() => segmentLook(latest)).toEqual(active);
    await expect
      .poll(async () => (await textContrast(label(frontPage))) / open)
      .toBeLessThan(0.6);
  });

  test("names the lock on Front Page's Tooltip and description", async ({
    page,
  }) => {
    await openGrid(page, 1280, { profile: { feed_pref: "daily" } });
    const frontPage = radio(page, "Front Page");
    await expect(frontPage).toBeDisabled();
    await expect(frontPage).toHaveAccessibleDescription(lockReason);
    await frontPage.hover();
    const tooltip = frontPage.locator(".tooltip-bubble");
    await expect(tooltip).toBeVisible();
    await expect(tooltip).toHaveText(lockReason);
  });
});

test.describe("the order and Window segments at 1280px", () => {
  test("name themselves and their keys in Tooltips, with no native title", async ({
    page,
  }) => {
    await openGrid(page, 1280);
    const header = page.locator(".app-header");
    await expect(header.locator('[role="radio"]')).toHaveCount(5);
    await expect(header.locator('[role="radio"][title]')).toHaveCount(0);
    await expect(header.locator('[role="radiogroup"][title]')).toHaveCount(0);
    for (const [name, key] of [
      ["Front Page", "t"],
      ["Latest", "t"],
      ["Today", "g → t"],
      ["Yesterday", "g → y"],
      ["All", "g → a"],
    ]) {
      const segment = radio(page, name);
      await segment.hover();
      const tooltip = segment.locator(".tooltip-bubble");
      await expect(tooltip).toBeVisible();
      await expect(tooltip).toHaveText(`${name}${key}`);
    }
  });
});

/** The inner markup of `control`'s glyph. */
const glyph = (control: Locator) =>
  control.locator("svg").evaluate((svg) => svg.innerHTML);

test("the Scope trigger shows the Tag strip's # glyph", async ({ page }) => {
  await openGrid(page, 1280);
  const trigger = page.getByRole("button", {
    name: "Scope to a tag or feed",
    exact: true,
  });
  await expect(trigger).toBeVisible();
  const header = await glyph(trigger);
  await page.setViewportSize({ width: 390, height: 800 });
  const strip = page
    .getByRole("toolbar", { name: "Tags" })
    .getByRole("button", { name: "Scope to a tag or feed", exact: true });
  await expect(strip).toBeVisible();
  expect(header).toBe(await glyph(strip));
});

for (const width of [1280, 390])
  test.describe(`the empty Scope picker at ${width}px`, () => {
    for (const [name, feeds, copy] of [
      ["with no Feeds", [], "No Feeds yet"],
      [
        "with every Feed muted",
        [feed("daily", "Daily", ["design"], true)],
        "All Feeds muted",
      ],
    ] as const)
      test(`says "${copy}" ${name}`, async ({ page }) => {
        await openGrid(page, width, { feeds: [...feeds] });
        await page
          .getByRole("button", { name: "Scope to a tag or feed", exact: true })
          .filter({ visible: true })
          .click();
        await expect(
          page.getByRole("combobox", { name: "Scope to a tag or feed" }),
        ).toBeFocused();
        await expect(page.getByRole("listbox")).toHaveText(copy);
      });
  });
