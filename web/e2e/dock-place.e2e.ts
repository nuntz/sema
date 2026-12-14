import { animationsFinished } from "./animations";
import { openGrid } from "./grid-fixture";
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
    await page.getByRole("button", { name: "Close video" }).click();
    await expect(docked(page)).toHaveCount(0);
    await expect(surface).toBeVisible();
    await expect
      .poll(() =>
        surface.evaluate((element) => element.contains(document.activeElement)),
      )
      .toBe(true);
  });
