import {
  compactHeaderMaxWidth,
  phoneViewportMaxWidth,
  smallPhoneMaxWidth,
} from "../src/viewport";
import { animationsFinished } from "./animations";
import { openGrid } from "./grid-fixture";
import { box } from "./grid-header";
import { expect, type Page, test } from "./test";
import { stubYouTube } from "./youtube-stub";

const pill = (page: Page) =>
  page.getByRole("button", { name: "1 new", exact: true });

/** Answers the next poll with `count` new Items ahead of the fixture's Item,
 * and waits for the pill that counts them. */
async function arrive(page: Page, count = 1) {
  await page.route("**/api/items?*", (route) =>
    route.fulfill({
      json: {
        items: Array.from({ length: count }, (_, index) => ({
          item_id: index === 0 ? "arrival" : `arrival-${index}`,
          feed_id: "daily",
          feed_title: "Daily",
          url: `https://example.com/arrival/${index}`,
          title: "A new arrival",
          summary: "Fetched after the grid loaded",
          published_ts: new Date().toISOString(),
          fetched_ts: new Date().toISOString(),
          has_body: false,
          extract_quality: 0.8,
          score: 0.5,
          size: "M",
          read: false,
          signal: 0,
          hearted: false,
        })),
        next_cursor: null,
      },
    }),
  );
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  if (count === 1) await expect(pill(page)).toBeVisible();
}

// The pill groups its count as every count in the header does (#197).
test("the N new pill groups a large count", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await openGrid(page, "body");
  await arrive(page, 1234);
  await expect(
    page.getByRole("button", { name: "1,234 new", exact: true }),
  ).toBeVisible();
});

// Below the desktop header the grid has no Scope cell row for the pill.
const compactWidths = [
  smallPhoneMaxWidth - 1,
  phoneViewportMaxWidth - 1,
  phoneViewportMaxWidth,
  compactHeaderMaxWidth - 1,
];

test.describe("the N new pill without a Scope cell row", () => {
  for (const width of compactWidths)
    test(`sits at the bottom, clear of the first title, at ${width}px`, async ({
      page,
    }) => {
      await page.setViewportSize({ width, height: 780 });
      const { cell } = await openGrid(page, "body");
      await arrive(page);
      const title = cell.locator(".cell-copy h2");
      await expect
        .poll(async () => {
          const [pillBox, titleBox] = await Promise.all([
            box(pill(page)),
            box(title),
          ]);
          return {
            nearBottom: 780 - (pillBox.y + pillBox.height) <= 24,
            clearOfTitle:
              pillBox.y >= titleBox.y + titleBox.height ||
              pillBox.y + pillBox.height <= titleBox.y,
          };
        })
        .toEqual({ nearBottom: true, clearOfTitle: true });
      await page.screenshot({ path: `/tmp/sema-pill-phone-${width}.png` });
    });
});

/** An unscoped, caught-up grid: read Items exist, nothing is unread. */
async function openCaughtUp(page: Page) {
  await page.addInitScript(() => localStorage.setItem("sema.signed-in", "1"));
  await page.route("**/api/**", async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (!path.startsWith("/api/")) return route.continue();
    if (route.request().method() !== "GET")
      return route.fulfill({ status: 204 });
    if (path === "/api/me")
      return route.fulfill({
        json: {
          profile: { email: "reader@example.com", order_pref: "chrono" },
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
    if (path === "/api/feeds")
      return route.fulfill({
        json: {
          feeds: [
            {
              feed_id: "daily",
              title: "Daily",
              url: "https://example.com/feed",
            },
          ],
        },
      });
    if (path === "/api/feeds/counts")
      return route.fulfill({
        json: { feeds: { daily: { all: 3, unread: 0 } } },
      });
    if (path === "/api/items")
      return route.fulfill({
        json: { items: [], has_read: true, next_cursor: null },
      });
    if (path === "/api/stories")
      return route.fulfill({ json: { stories: [] } });
    return route.fulfill({ json: {} });
  });
  await page.goto("/");
}

test("an unscoped grid with nothing unread keeps its Scope cell for the pill", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await openCaughtUp(page);
  const scopeCell = page.getByRole("heading", { name: /^All/ });
  await expect(scopeCell).toHaveText("All0 unread items");
  await arrive(page);
  await expect
    .poll(async () => {
      const [pillBox, titleBox] = await Promise.all([
        box(pill(page)),
        box(page.locator(".scope-cell__title")),
      ]);
      return Math.abs(
        pillBox.y + pillBox.height / 2 - titleBox.y - titleBox.height / 2,
      );
    })
    .toBeLessThanOrEqual(2);
  // The pill keeps to the Scope cell's row: nothing below it starts above
  // the pill's bottom.
  await expect
    .poll(async () => {
      const pillBox = await box(pill(page));
      return page
        .locator(".grid-cell, .end-of-feed")
        .evaluateAll(
          (elements, bottom) =>
            elements.every(
              (element) => element.getBoundingClientRect().top >= bottom,
            ),
          pillBox.y + pillBox.height,
        );
    })
    .toBe(true);
  await page.screenshot({ path: "/tmp/sema-pill-scope-zero-1280.png" });
});

test.describe("the N new pill above the bottom surfaces", () => {
  // Below 860px the pill rises from the bottom edge, over the notice stack
  // and the Dock; the Signal hint floats in the stack at every width.
  const surfaces: [string, string, (page: Page) => Promise<void>, number[]][] =
    [
      [
        "a Docked Video Item",
        '.video-stage[data-mode="dock"]',
        async (page) => {
          await page.keyboard.press("i");
          await expect(page.locator(".video-stage iframe")).toHaveAttribute(
            "data-state",
            "1",
          );
          await page.keyboard.press("Escape");
          await expect(
            page.locator('.video-stage[data-mode="dock"]'),
          ).toBeVisible();
          await animationsFinished(page.locator(".video-stage"));
        },
        [390, compactHeaderMaxWidth - 1],
      ],
      [
        "a toast",
        ".link-toast",
        async (page) => {
          await page.keyboard.press("c");
          await expect(page.locator(".link-toast")).toHaveText("Link copied");
        },
        [390, compactHeaderMaxWidth - 1],
      ],
      [
        "the clear's Undo toast",
        ".finish-undo-toast",
        async (page) => {
          await page
            .getByRole("button", { name: /Mark the rest read & clear/ })
            .click();
          await expect(page.locator(".finish-undo-toast")).toBeVisible();
        },
        [390, compactHeaderMaxWidth - 1],
      ],
      [
        "a notice",
        ".signal-hint",
        async (page) => {
          await page.keyboard.press("+");
          await expect(page.locator(".signal-hint")).toHaveText(
            /Boosted. Sizes change from tomorrow./,
          );
        },
        [
          390,
          phoneViewportMaxWidth - 1,
          phoneViewportMaxWidth,
          compactHeaderMaxWidth - 1,
        ],
      ],
    ];
  for (const [name, selector, raise, widths] of surfaces)
    for (const width of widths)
      test(`rises above ${name} and still takes a tap at ${width}px`, async ({
        page,
        context,
      }) => {
        await context.grantPermissions(["clipboard-read", "clipboard-write"]);
        await page.setViewportSize({ width, height: 780 });
        await stubYouTube(page);
        await openGrid(page, "youtube");
        await arrive(page);
        await raise(page);
        const surface = page.locator(selector);
        await expect
          .poll(async () => {
            const [pillBox, surfaceBox] = await Promise.all([
              box(pill(page)),
              box(surface),
            ]);
            const gap = surfaceBox.y - (pillBox.y + pillBox.height);
            return gap >= 0 && gap <= 12;
          })
          .toBe(true);
        await page.screenshot({
          path: `/tmp/sema-pill-above${selector.replace(/\W+/g, "-")}${width}.png`,
        });
        await pill(page).click();
        await expect(pill(page)).toHaveCount(0);
        await expect(page.locator('[data-item-id="arrival"]')).toBeVisible();
      });
});
