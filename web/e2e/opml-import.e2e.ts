import type { Feed } from "../src/types";
import { textContrast } from "./contrast";
import { expect, type Page, test } from "./test";

// OPML import says what it couldn't import and why (#159, ADR 0009): the
// server returns each unsupported entry's title, URL and reason, and the
// Settings view lists them under the count.

const now = new Date("2026-09-13T12:00:00Z");
const redditEnded =
  "Reddit ended its public feeds, so Sema can’t follow subreddits.";
const untitledAddress = `https://www.reddit.com/r/${"castlesandkeeps".repeat(8)}/top.rss?t=day`;

const feed: Feed = {
  feed_id: "feed-0",
  title: "A List Apart",
  url: "https://alistapart.example/feed",
  connector: "rss",
  tags: ["design"],
  muted: false,
  hide_shorts: false,
  always_generate: false,
  fetch_interval_h: 24,
  cadence_pin_h: 24,
  effective_cadence_h: 24,
  link_feed: false,
  link_item_count: 0,
  last_fetch_at: now.toISOString(),
  error_count: 0,
  next_fetch_at: "",
  prior: 0,
  prior_signals: 0,
  status: "ok",
  item_count: 40,
  extraction_sample: 0,
};

type ImportReply = { status: number; json: unknown };

async function openSettings(
  page: Page,
  replies: ImportReply[],
  touch: boolean,
) {
  const imports: ImportReply[] = [...replies];
  await page.clock.setFixedTime(now);
  await page.addInitScript(() => localStorage.setItem("sema.signed-in", "1"));
  await page.route("**/api/**", async (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    if (!path.startsWith("/api/")) return route.continue();
    if (path === "/api/me")
      return route.fulfill({
        json: {
          profile: {
            email: "reader@example.com",
            created_at: now.toISOString(),
            order_pref: "interest",
            heart_count: 0,
          },
          heart_count: 0,
          signal_count: 0,
          model: { explicit_count: 0, implicit_count: 0 },
        },
      });
    if (path === "/api/feeds/import" && request.method() === "POST") {
      const reply = imports.shift();
      if (!reply) throw new Error("Unexpected OPML import");
      return route.fulfill(reply);
    }
    if (path === "/api/feeds/counts")
      return route.fulfill({ json: { feeds: {} } });
    if (path === "/api/feeds" && request.method() === "GET")
      return route.fulfill({ json: { feeds: [feed] } });
    if (path === "/api/items")
      return route.fulfill({ json: { items: [], next_cursor: null } });
    return route.fulfill({ json: {} });
  });
  await page.goto("/");
  // The empty Live Window offers Settings at every width; the header's
  // trigger moves into the overflow menu on a phone.
  const settings = page
    .locator(".original-cta")
    .filter({ hasText: "Feeds & settings" });
  if (touch) await settings.tap();
  else await settings.click();
  await expect(page.locator(".feed-manage-row")).toHaveCount(1);
}

async function importFile(page: Page, touch: boolean, contents: string) {
  const chooser = page.waitForEvent("filechooser");
  const button = page.getByRole("button", { name: "Import", exact: true });
  if (touch) await button.tap();
  else await button.click();
  await (await chooser).setFiles({
    name: "feeds.opml",
    mimeType: "text/xml",
    buffer: Buffer.from(contents),
  });
}

/** Every element of the import report sits inside the viewport, wrapping
 * rather than running past its right edge. */
async function overflowingParts(page: Page) {
  return page.locator(".opml-report").evaluate((report) => {
    const right = document.documentElement.clientWidth;
    return [report, ...report.querySelectorAll("*")]
      .filter((element) => element.getBoundingClientRect().right > right + 0.5)
      .map((element) => element.textContent?.slice(0, 40));
  });
}

const cells = [
  { width: 390, touch: true },
  { width: 1280, touch: false },
];

for (const { width, touch } of cells)
  for (const theme of ["dark", "light"] as const)
    test.describe(`at ${width}px, ${theme}, by ${touch ? "touch" : "mouse"}`, () => {
      test.use({ hasTouch: touch });

      test.beforeEach(async ({ page }) => {
        await page.emulateMedia({ colorScheme: theme });
        await page.setViewportSize({ width, height: 800 });
      });

      test("OPML import lists the entries it couldn't import, with why", async ({
        page,
      }) => {
        await openSettings(
          page,
          [
            {
              status: 202,
              json: {
                imported: 2,
                unsupported: [
                  {
                    title: "Castles subreddit",
                    url: "https://www.reddit.com/r/castles/.rss",
                    reason: redditEnded,
                  },
                  { url: untitledAddress, reason: redditEnded },
                ],
              },
            },
            {
              status: 202,
              json: {
                imported: 0,
                unsupported: [
                  {
                    title: "Castles subreddit",
                    url: "https://www.reddit.com/r/castles/.rss",
                    reason: redditEnded,
                  },
                ],
              },
            },
          ],
          touch,
        );

        await importFile(page, touch, "<opml>two feeds and Reddit</opml>");
        const report = page.locator(".opml-report");
        await expect(report.locator(".form-message")).toHaveText(
          "2 feeds imported.",
        );
        await expect(report.locator(".form-message")).not.toHaveClass(
          /\berror\b/,
        );
        const entries = report.getByRole("listitem");
        await expect(entries).toHaveCount(2);
        await expect(entries.nth(0)).toContainText("Castles subreddit");
        await expect(entries.nth(0)).toContainText(redditEnded);
        // An untitled entry is named by its address.
        await expect(entries.nth(1)).toContainText(untitledAddress);
        await expect(entries.nth(1)).toContainText(redditEnded);
        // A feed's name is bookkeeping, so mono; its reason is a sentence
        // (The Edge Print Rule).
        await expect(
          entries.nth(0).locator(".opml-unsupported-name"),
        ).toHaveCSS("font-family", /^"IBM Plex Mono"/);
        await expect(
          entries.nth(0).locator(".opml-unsupported-reason"),
        ).toHaveCSS("font-family", /^"Instrument Sans"/);
        await expect.poll(() => overflowingParts(page)).toEqual([]);
        for (const part of await entries.locator("*").all())
          await expect
            .poll(() => textContrast(part))
            .toBeGreaterThanOrEqual(4.5);

        await importFile(page, touch, "<opml>only Reddit</opml>");
        await expect(report.locator(".form-message")).toHaveText(
          "No feeds imported.",
        );
        await expect(entries).toHaveCount(1);
        await expect(entries).toContainText("Castles subreddit");
        await expect(entries).toContainText(redditEnded);
        // The count line comes before the list.
        await expect
          .poll(() =>
            report.evaluate((element) => {
              const line = element.querySelector(".form-message");
              const list = element.querySelector("ul");
              return Boolean(
                line &&
                  list &&
                  line.getBoundingClientRect().bottom <=
                    list.getBoundingClientRect().top,
              );
            }),
          )
          .toBe(true);
      });

      test("OPML import names a bad file in plain words", async ({ page }) => {
        await openSettings(
          page,
          [
            {
              status: 400,
              json: {
                error: "parse OPML: XML syntax error on line 1: unexpected EOF",
              },
            },
            { status: 400, json: { error: "no OPML file found" } },
          ],
          touch,
        );

        await importFile(page, touch, "<opml");
        const message = page.locator(".opml-report .form-message");
        await expect(message).toHaveText("That file isn't OPML.");
        await expect(message).toHaveClass(/\berror\b/);
        await expect(
          page.locator(".opml-report").getByRole("listitem"),
        ).toHaveCount(0);

        await importFile(page, touch, "<opml><body/></opml>");
        await expect(message).toHaveText("That file lists no feeds.");
        await expect(message).toHaveClass(/\berror\b/);
      });
    });

test("the OPML section says what it moves in the glossary's words", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await openSettings(page, [], false);
  await expect(page.locator(".feed-transfer")).toContainText(
    "Move titles, Tags, Mute and Cadence.",
  );
});
