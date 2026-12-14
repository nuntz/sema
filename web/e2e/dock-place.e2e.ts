import { animationsFinished } from "./animations";
import { clickCellTitle, openGrid } from "./grid-fixture";
import { itemCounts, stubGridAPI } from "./grid-header";
import { simulateSafeArea } from "./standalone";
import { expect, type Page, test } from "./test";
import { landscapePhone } from "./touch";
import { stubYouTube } from "./youtube-stub";

// The Dock's place and layering (#221): it keeps its gap from every edge,
// never hides the grid's end, and beside an Overlay answers only to its own
// buttons without disturbing that Overlay (GLOSSARY, Dock).

const docked = (page: Page) => page.locator('.video-stage[data-mode="dock"]');
const player = (page: Page) => page.locator(".video-stage iframe");

async function dockFromPeek(page: Page) {
  await page.keyboard.press("i");
  await expect(player(page)).toHaveAttribute("data-state", "1");
  await page.keyboard.press("Escape");
  await expect(docked(page)).toBeVisible();
}

/** The Dock's own `--dock-gap`, in pixels. */
const dockGap = (page: Page) =>
  docked(page).evaluate((element) =>
    Number.parseFloat(getComputedStyle(element).getPropertyValue("--dock-gap")),
  );

test.describe("on a phone on its side", () => {
  test.use({ viewport: landscapePhone, hasTouch: true });

  // Its bottom adds the gap to the inset; so does its right edge (PD2-19).
  test("with 47px side insets, the Dock's right edge is --dock-gap inside the safe edge", async ({
    page,
  }) => {
    const inset = 47;
    await stubYouTube(page);
    await openGrid(page, "youtube");
    await simulateSafeArea(page, { left: inset, right: inset });
    await dockFromPeek(page);
    await animationsFinished(docked(page));
    const gap = await dockGap(page);
    expect(gap).toBeGreaterThan(0);
    await expect
      .poll(() =>
        docked(page).evaluate(
          (element) => innerWidth - element.getBoundingClientRect().right,
        ),
      )
      .toBe(inset + gap);
  });
});

// A Feed Scope's chip takes the header's room, so from 431px to the phone
// edge More holds the theme toggle, Archive and Feeds & settings.
const longTag = "infrastructure-and-observability";
async function openScopedGrid(page: Page) {
  const feeds = [
    {
      feed_id: "daily",
      title: "The Verge — Technology",
      url: "https://example.com/feed",
      connector: "rss",
      tags: [longTag],
      item_count: 1,
    },
  ];
  await stubGridAPI(page, {
    profile: { feed_pref: "daily" },
    feeds: () => feeds,
    counts: () => itemCounts(feeds),
    items: () => [
      {
        item_id: "peek",
        feed_id: "daily",
        feed_title: "The Verge — Technology",
        connector: "rss",
        url: "https://youtu.be/dQw4w9WgXcQ",
        title: "Image article",
        summary: "A video",
        published_ts: "2026-09-07T12:00:00Z",
        fetched_ts: "2026-09-07T12:00:00Z",
        has_body: false,
        media_url: "/media/e2e/lightbox-images/1.svg",
        media_type: "image",
        media_w: 1600,
        media_h: 1000,
        extract_quality: 0.8,
        score: 0.5,
        size: "M",
        read: false,
        signal: 0,
        hearted: false,
      },
    ],
  });
  await page.goto("/");
  const cell = page.locator('[data-item-id="peek"]');
  await expect(cell).toBeVisible();
  await cell.locator(".cell-main").focus();
}

// The phone's More and Filter sheets cover the Dock as the action sheet does,
// so it waits inert while one is open (PD2-24). At 723px nothing has moved
// into More, which shows only once the row runs out (header-fit.e2e.ts), so
// its rows take 431px and the small phone's 390px.
for (const [width, sheet] of [
  [390, "More options"],
  [431, "More options"],
  [431, "Filter"],
  [723, "Filter"],
] as const)
  test(`at ${width}px the phone ${sheet} sheet makes the Dock inert`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 780 });
    await stubYouTube(page);
    await openScopedGrid(page);
    await dockFromPeek(page);
    const inert = () =>
      docked(page).evaluate((element) => (element as HTMLElement).inert);
    await expect.poll(inert).toBe(false);
    await page
      .locator(".app-header")
      .getByRole("button", {
        name: sheet === "Filter" ? /^Filter: / : "More",
      })
      .click();
    const dialog = page.getByRole("dialog", { name: sheet, exact: true });
    await expect(dialog).toBeVisible();
    await expect.poll(inert).toBe(true);
    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
    await expect.poll(inert).toBe(false);
  });

// Beside an Overlay the Dock answers only to its own buttons, and using them
// never closes that Overlay: a click on Close is not an outside click for
// Search, and once the Dock goes, focus is back in the Overlay (PD2-23).
for (const overlay of ["Settings & Feeds", "Search"] as const)
  test(`beside ${overlay}, a click on the Dock's Close leaves focus in it, and it stays open`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await stubYouTube(page);
    await openGrid(page, "youtube");
    await dockFromPeek(page);
    const surface =
      overlay === "Search"
        ? page.locator(".search-field")
        : page.locator(".feeds-view");
    if (overlay === "Search") await page.keyboard.press("/");
    else await page.getByRole("button", { name: "Feeds & settings" }).click();
    await expect(surface).toBeVisible();
    await expect(docked(page)).not.toHaveClass(/is-covered/);
    await page.getByRole("button", { name: "Close the Dock" }).click();
    await expect(docked(page)).toHaveCount(0);
    await expect(surface).toBeVisible();
    await expect
      .poll(() =>
        surface.evaluate((element) => element.contains(document.activeElement)),
      )
      .toBe(true);
  });

// With no Overlay open, the Dock's buttons take focus from a press as any
// button does; only beside an Overlay does the strip keep it (PD2-23).
test("with no Overlay open, a press on the Dock's Close focuses it", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await stubYouTube(page);
  await openGrid(page, "youtube");
  await dockFromPeek(page);
  const close = docked(page).getByRole("button", { name: "Close the Dock" });
  const box = await close.boundingBox();
  if (!box) throw new Error("Close is not laid out");
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await expect(close).toBeFocused();
  await page.mouse.up();
  await expect(docked(page)).toHaveCount(0);
});

// A press on the strip outside its buttons never takes focus, Overlay or not,
// so beside the reader its keys still scroll (PD2-23).
test("beside a reader, a press on the Dock's title leaves the reader focused", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await stubYouTube(page);
  await openGrid(page, "youtube", false, "M", { second: "article" });
  await dockFromPeek(page);
  await clickCellTitle(page.locator('[data-item-id="other"]'));
  await expect(page.locator(".reader")).toHaveAttribute(
    "aria-label",
    "Other article",
  );
  const scroll = page.locator(".reader-scroll");
  await expect(scroll).toBeFocused();
  await docked(page).locator(".video-dock-title").click();
  await expect(scroll).toBeFocused();
});

test("with no Overlay open, a press on the Dock's Expand focuses it", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await stubYouTube(page);
  await openGrid(page, "youtube");
  await dockFromPeek(page);
  const expand = docked(page).getByRole("button", { name: "Expand the Dock" });
  const box = await expand.boundingBox();
  if (!box) throw new Error("Expand is not laid out");
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await expect(expand).toBeFocused();
  await page.mouse.up();
  await expect(docked(page)).toHaveCount(0);
});

// The Docked player is a cross-origin iframe, not one of the Dock's buttons:
// a click inside it is an outside click, so an empty Search closes, while a
// click on the Dock's Close leaves Search open with its field focused (#212).
const searchField = (page: Page) =>
  page.getByRole("searchbox", { name: "Search live and Kept Items" });

test("beside an empty Search, a click in the Docked player closes Search, and a click on the Dock's Close does not", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await stubYouTube(page, { controls: true });
  await openGrid(page, "youtube");
  await dockFromPeek(page);
  await page.keyboard.press("/");
  await expect(searchField(page)).toBeFocused();
  await page.getByRole("button", { name: "Close the Dock" }).click();
  await expect(docked(page)).toHaveCount(0);
  await expect(page.locator(".search-field")).toBeVisible();
  await expect(searchField(page)).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(page.locator(".search-field")).toHaveCount(0);

  await dockFromPeek(page);
  await page.keyboard.press("/");
  await expect(searchField(page)).toBeFocused();
  await page
    .frameLocator(".video-stage iframe")
    .getByRole("button", { name: "Mute" })
    .click();
  await expect(player(page)).toBeFocused();
  await expect(page.locator(".search-field")).toHaveCount(0);
  await expect
    .poll(() => page.evaluate(() => history.state?.sema ?? "none"))
    .toBe("none");
});

// The pointer leaving the Docked player blurs it, as YouTube's controls keep
// every key once used; beside an Overlay that stays open, that Overlay takes
// the keys back: Feeds' view, or a Search's field with a query (#221, #212).
test("beside Settings & Feeds, once the pointer leaves the Docked player after a click in it, the arrow keys scroll Feeds again", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await stubYouTube(page, { controls: true });
  await openGrid(page, "youtube");
  await dockFromPeek(page);
  await page.getByRole("button", { name: "Feeds & settings" }).click();
  const feeds = page.locator(".feeds-view");
  await expect(feeds).toBeVisible();
  await page
    .frameLocator(".video-stage iframe")
    .getByRole("button", { name: "Mute" })
    .click();
  await expect(player(page)).toBeFocused();
  await page.mouse.move(400, 400);
  await expect
    .poll(() =>
      feeds.evaluate((element) => element.contains(document.activeElement)),
    )
    .toBe(true);
  await page.keyboard.press("ArrowDown");
  await expect
    .poll(() => feeds.evaluate((element) => element.scrollTop))
    .toBeGreaterThan(0);
});

test("beside a Search holding a query, once the pointer leaves the Docked player after a click in it, Search's field has focus again", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await stubYouTube(page, { controls: true });
  await openGrid(page, "youtube");
  await dockFromPeek(page);
  await page.keyboard.press("/");
  await page.keyboard.type("rust");
  await expect(searchField(page)).toBeFocused();
  await page
    .frameLocator(".video-stage iframe")
    .getByRole("button", { name: "Mute" })
    .click();
  await expect(player(page)).toBeFocused();
  await expect(page.locator(".search-field")).toBeVisible();
  await page.mouse.move(400, 400);
  await expect(searchField(page)).toBeFocused();
  await expect(searchField(page)).toHaveValue("rust");
});

// A finger lifting off the stage leaves it at once, but only a mouse hands
// focus on: a tap would otherwise focus Search's field and raise the
// on-screen keyboard unasked (#212).
test.describe("touch", () => {
  test.use({ hasTouch: true });

  // The finger lifting off Expand hands Feeds the keys before Expand's click
  // runs; the Peek it opens still takes focus (#212).
  test("at 1280 beside Settings & Feeds, a tap on Expand after one in the player opens the video Peek with focus inside it", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await stubYouTube(page, { controls: true });
    await openGrid(page, "youtube");
    await dockFromPeek(page);
    await page.getByRole("button", { name: "Feeds & settings" }).click();
    await expect(page.locator(".feeds-view")).toBeVisible();
    await page
      .frameLocator(".video-stage iframe")
      .getByRole("button", { name: "Mute" })
      .tap();
    await expect(player(page)).toBeFocused();
    await docked(page).getByRole("button", { name: "Expand the Dock" }).tap();
    const peek = page.locator(".video-peek");
    await expect(peek).toBeVisible();
    await expect
      .poll(() =>
        peek.evaluate((element) => element.contains(document.activeElement)),
      )
      .toBe(true);
  });

  test("at 1280 beside Settings & Feeds, a tap on the Dock's strip after one in the player gives Feeds the keys again", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await stubYouTube(page, { controls: true });
    await openGrid(page, "youtube");
    await dockFromPeek(page);
    await page.getByRole("button", { name: "Feeds & settings" }).click();
    const feeds = page.locator(".feeds-view");
    await expect(feeds).toBeVisible();
    await page
      .frameLocator(".video-stage iframe")
      .getByRole("button", { name: "Mute" })
      .tap();
    await expect(player(page)).toBeFocused();
    await docked(page)
      .locator(".video-dock-strip")
      .tap({
        position: { x: 8, y: 8 },
      });
    await expect
      .poll(() =>
        feeds.evaluate((element) => element.contains(document.activeElement)),
      )
      .toBe(true);
  });

  test("at 1280 beside a Search holding a query, a tap on the Dock's strip after one in the player blurs the player and leaves Search's field unfocused", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await stubYouTube(page, { controls: true });
    await openGrid(page, "youtube");
    await dockFromPeek(page);
    await page.keyboard.press("/");
    await page.keyboard.type("rust");
    await expect(searchField(page)).toBeFocused();
    await page
      .frameLocator(".video-stage iframe")
      .getByRole("button", { name: "Mute" })
      .tap();
    await expect(player(page)).toBeFocused();
    await docked(page)
      .locator(".video-dock-strip")
      .tap({
        position: { x: 8, y: 8 },
      });
    await expect(player(page)).not.toBeFocused();
    await expect(searchField(page)).not.toBeFocused();
    await expect(searchField(page)).toHaveValue("rust");
  });
});

// The grid's end clears the Dock while Docked, so the finish card's action,
// which sits at the grid's end, scrolls clear of the Dock even with the
// notice stack lifting it, on short touch screens too (PD2-7).
for (const { width, height, touch } of [
  { width: 667, height: 375, touch: true },
  { ...landscapePhone, touch: true },
  { width: 390, height: 844, touch: false },
  { width: 1280, height: 800, touch: false },
])
  test.describe(`${touch ? "touch" : "mouse"} at ${width}×${height}`, () => {
    test.use({ viewport: { width, height }, hasTouch: touch });

    test("the finish card's button is not under the Dock", async ({
      page,
      context,
    }) => {
      await context.grantPermissions(["clipboard-read", "clipboard-write"]);
      await page.clock.install();
      await stubYouTube(page);
      await openGrid(page, "youtube");
      await dockFromPeek(page);
      // Frozen from here, so no member's timer ends it mid-check.
      await page.clock.pauseAt((await page.evaluate(() => Date.now())) + 1_000);
      await page.locator('[data-item-id="peek"] .cell-main').focus();
      await page.keyboard.press("+");
      await expect(page.locator(".signal-hint")).toBeVisible();
      await page.keyboard.press("c");
      await expect(page.locator(".link-toast")).toHaveText("Link copied");
      await animationsFinished(docked(page));
      await expect(
        page.getByRole("button", {
          name: "Mark the rest read & clear",
          exact: true,
        }),
      ).toBeAttached();
      // Scrolls the grid so the button centres between the grid's top and the
      // Dock's, as far as the grid's end allows, and reports where it lands.
      await expect
        .poll(() =>
          page.evaluate(() => {
            const scroller =
              document.querySelector<HTMLElement>(".grid-scroll");
            const target = [...document.querySelectorAll("button")].find(
              (element) =>
                element.textContent?.trim() === "Mark the rest read & clear",
            );
            const dock = document.querySelector(
              '.video-stage[data-mode="dock"]',
            );
            if (!scroller || !target || !dock) return "missing";
            const docked = dock.getBoundingClientRect();
            const view = scroller.getBoundingClientRect();
            const before = target.getBoundingClientRect();
            scroller.scrollTop +=
              (before.top + before.bottom) / 2 - (view.top + docked.top) / 2;
            const box = target.getBoundingClientRect();
            const problems: string[] = [];
            if (box.top < view.top || box.bottom > view.bottom)
              problems.push(
                `button ${Math.round(box.top)}–${Math.round(box.bottom)} outside the grid's ${Math.round(view.top)}–${Math.round(view.bottom)}`,
              );
            if (
              box.left < docked.right &&
              docked.left < box.right &&
              box.top < docked.bottom &&
              docked.top < box.bottom
            )
              problems.push(
                `button ${Math.round(box.top)}–${Math.round(box.bottom)} under the Dock from ${Math.round(docked.top)}`,
              );
            return problems.join("; ") || "clear";
          }),
        )
        .toBe("clear");
    });
  });
