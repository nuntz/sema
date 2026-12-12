import { phoneViewportMaxWidth } from "../src/viewport";
import { animationTimeline, startedAnimations } from "./animations";
import { stubGridAPI } from "./grid-header";
import { expect, type Page, test } from "./test";

// The Tag strip under the compact header (#195): it collapses and returns in
// place when a key scrolls the grid, slides for a wheel or a finger, and keeps
// its place across a Scope change and a counts reload.

const tags = ["alpha", "beta", "gamma", "delta", "epsilon", "zeta", "eta"];
const feeds = tags.map((tag) => ({
  feed_id: `feed-${tag}`,
  title: `Feed ${tag}`,
  url: `https://${tag}.example.com/feed`,
  tags: [tag],
}));
// Ranked by unread, the strip reads alpha first; ranked with read, eta.
const counts = Object.fromEntries(
  feeds.map((feed, index) => [
    feed.feed_id,
    { all: 100 + index * 40, unread: 70 - index * 10 },
  ]),
);
const items = Array.from({ length: 60 }, (_, index) => ({
  item_id: `item-${index}`,
  feed_id: feeds[index % feeds.length].feed_id,
  feed_title: feeds[index % feeds.length].title,
  url: `https://example.com/${index}`,
  title: `Item ${index}`,
  summary: `Summary of item ${index}`,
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
}));

/** Opens the live grid over seven tagged Feeds; `countsDelay` holds every
 * counts response after the first. */
async function openStrip(page: Page, countsDelay = () => Promise.resolve()) {
  let answered = 0;
  await stubGridAPI(page, {
    feeds: () => feeds,
    counts: () => counts,
    items: () => items,
    async answer(_request, url) {
      if (url.pathname === "/api/feeds/counts" && answered++ > 0)
        await countsDelay();
      return false;
    },
  });
  await page.goto("/");
  await expect(chips(page)).toHaveCount(tags.length);
}

const strip = (page: Page) => page.locator(".tag-strip");
const chips = (page: Page) =>
  page.locator(
    ".tag-strip__chip:not(.tag-strip__chip--hash, .tag-strip__chip--feeds)",
  );
const scroller = (page: Page) => page.locator(".tag-strip__scroller");

for (const width of [390, phoneViewportMaxWidth - 1])
  test(`at ${width}px a key collapses and returns the strip in place, and a wheel slides it`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 700 });
    await openStrip(page);
    await page.locator('[data-item-id="item-0"] .cell-main').focus();
    const hold = await animationTimeline(page);
    await hold(true);

    await page.keyboard.press("PageDown");
    await expect(strip(page)).toHaveClass(/tag-strip--collapsed/);
    await expect.poll(() => startedAnimations(strip(page))).toEqual([]);
    await page.keyboard.press("Home");
    await expect(strip(page)).not.toHaveClass(/tag-strip--collapsed/);
    await expect.poll(() => startedAnimations(strip(page))).toEqual([]);

    // A wheel after the keys still slides it: the last input was a hand.
    await page.mouse.move(width / 2, 500);
    await page.mouse.wheel(0, 400);
    await expect(strip(page)).toHaveClass(/tag-strip--collapsed/);
    await expect
      .poll(() => startedAnimations(strip(page)))
      .toContain("transition:transform on .tag-strip.tag-strip--collapsed");
  });

test("choosing a chip leaves the strip scrolled where it was", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 700 });
  await openStrip(page);
  await scroller(page).evaluate((element) => {
    element.scrollLeft = 160;
  });
  const scopeName = page.locator(".app-header .active-tag-chip .tag-chip-name");
  for (const tag of ["epsilon", "delta"]) {
    await chips(page).filter({ hasText: tag }).click();
    await expect(scopeName).toHaveText(tag);
    await expect(page.locator('[data-item-id="item-0"]')).toBeVisible();
    await expect
      .poll(() => scroller(page).evaluate((element) => element.scrollLeft))
      .toBe(160);
  }
});

test("the strip holds its chips while counts reload after an Unread toggle", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 700 });
  let release = () => {};
  let held = 0;
  const reply = new Promise<void>((resolve) => {
    release = resolve;
  });
  await openStrip(page, () => {
    held++;
    return reply;
  });
  const ranked = tags.map((tag, index) => `${tag}${70 - index * 10}`);
  await expect(chips(page)).toHaveText(ranked);
  // Every distinct layout of the strip's chips, frame by frame.
  await scroller(page).evaluate((element) => {
    const layouts: string[] = [];
    (window as unknown as { stripLayouts: string[] }).stripLayouts = layouts;
    const record = () => {
      const layout = [...element.querySelectorAll(".tag-strip__chip")]
        .map(
          (chip) =>
            `${chip.textContent}@${Math.round(chip.getBoundingClientRect().left)}`,
        )
        .join(" ");
      if (layouts.at(-1) !== layout) layouts.push(layout);
      requestAnimationFrame(record);
    };
    record();
  });
  // Read two frames on, so the recorder has seen the DOM the test just did.
  const layouts = () =>
    page.evaluate(async () => {
      for (let frame = 0; frame < 2; frame++)
        await new Promise(requestAnimationFrame);
      return (window as unknown as { stripLayouts: string[] }).stripLayouts;
    });

  const reloaded = page.waitForResponse("**/api/items?*");
  await page.keyboard.press("a");
  await reloaded;
  await expect.poll(() => held).toBeGreaterThan(0);
  await expect(chips(page)).toHaveText(ranked);
  expect(await layouts()).toHaveLength(1);

  // Once the counts arrive, the strip ranks them with read, in one change.
  release();
  await expect(chips(page)).toHaveText(
    [...tags].reverse().map((tag, index) => `${tag}${340 - index * 40}`),
  );
  expect(await layouts()).toHaveLength(2);
});
