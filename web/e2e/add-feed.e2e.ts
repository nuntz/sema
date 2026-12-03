import type { Feed, FeedCandidate } from "../src/types";
import { phoneViewportMaxWidth } from "../src/viewport";
import { expect, type Page, test } from "./test";

// Add feed never shows a stale choice, says why a discovery or an add failed
// in plain words, and fits at 320 (#163). The server puts each failure in
// plain words (cmd/api discoveryFailed); these replies are what it sends.

const now = new Date("2026-09-13T12:00:00Z");
const redditEnded =
  "Reddit ended its public feeds, so Sema can’t follow subreddits.";
const notFound = "That address answered 404 Not Found.";
const longTitle =
  `The Press Room ${"and its very long running title ".repeat(4)}`
    .slice(0, 120)
    .trim();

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

function candidate(index: number, title = `Candidate ${index}`): FeedCandidate {
  return {
    feed_url: `https://press.example/${"section/".repeat(6)}${index}.xml`,
    title,
    type: "rss",
    connector: "rss",
    item_count: 12_345,
    newest_item_ts: "2026-09-12T12:00:00Z",
  };
}

/** Twenty candidates, the first titled with 120 characters. */
const twenty = Array.from({ length: 20 }, (_, index) =>
  candidate(index, index === 0 ? longTitle : undefined),
);

/** A reply, sent once `hold` settles when it has one. */
type Reply = { status: number; json: unknown; hold?: Promise<void> };

async function openAddFeed(
  page: Page,
  touch: boolean,
  replies: { discover: Reply[]; add?: Reply[] },
) {
  const discover = [...replies.discover];
  const add = [...(replies.add ?? [])];
  const added: unknown[] = [];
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
    if (path === "/api/feeds/discover") {
      const reply = discover.shift();
      if (!reply) throw new Error("Unexpected discovery");
      await reply.hold;
      return route.fulfill({ status: reply.status, json: reply.json });
    }
    if (path === "/api/feeds" && request.method() === "POST") {
      added.push(request.postDataJSON());
      const reply = add.shift();
      if (!reply) throw new Error("Unexpected add");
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
  const settings = page
    .locator(".original-cta")
    .filter({ hasText: "Feeds & settings" });
  if (touch) await settings.tap();
  else await settings.click();
  await expect(page.locator(".feed-manage-row")).toHaveCount(1);
  const open = page.getByRole("button", { name: "Add feed", exact: true });
  if (touch) await open.tap();
  else await open.click();
  const dialog = page.getByRole("dialog", { name: "Add feed" });
  await expect(dialog).toBeVisible();
  return { dialog, added };
}

async function discover(page: Page, address: string) {
  const field = page.getByPlaceholder("example.com");
  await field.fill(address);
  await field.press("Enter");
}

async function press(touch: boolean, button: ReturnType<Page["locator"]>) {
  if (touch) await button.tap();
  else await button.click();
}

/** What in the dialog runs past it: an element outside the dialog's box, or
 * one whose content overflows it without an ellipsis. */
async function overflowingParts(page: Page) {
  return page.locator(".add-feed-dialog").evaluate((dialog) => {
    const box = dialog.getBoundingClientRect();
    return [...dialog.querySelectorAll<HTMLElement>("*")]
      .filter((element) => {
        const rect = element.getBoundingClientRect();
        if (rect.width === 0) return false;
        const outside =
          rect.left < box.left - 0.5 || rect.right > box.right + 0.5;
        const ellipsis = getComputedStyle(element).textOverflow === "ellipsis";
        const clipped =
          !ellipsis &&
          element.clientWidth > 0 &&
          element.scrollWidth > element.clientWidth + 1;
        return outside || clipped;
      })
      .map(
        (element) =>
          `${element.tagName.toLowerCase()}.${element.className}: ${element.textContent?.slice(0, 30)}`,
      );
  });
}

const cells = [
  { width: 320, touch: true },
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

      test("a failed discovery clears the last choice and says why", async ({
        page,
      }) => {
        const { dialog } = await openAddFeed(page, touch, {
          discover: [
            {
              status: 200,
              json: {
                candidates: [candidate(1, "The Press Room"), candidate(2)],
              },
            },
            { status: 422, json: { error: notFound, kind: "http_status" } },
            {
              status: 200,
              json: { candidates: [candidate(1, "The Press Room")] },
            },
            { status: 422, json: { error: redditEnded, kind: "reddit_ended" } },
          ],
        });
        const primary = dialog.locator("footer button.primary");

        await discover(page, "press.example");
        await expect(dialog.getByRole("radio")).toHaveCount(2);
        await expect(primary).toBeEnabled();

        await discover(page, "press.example/gone");
        const error = dialog.getByRole("alert");
        await expect(error).toContainText(notFound);
        await expect(error.locator(".form-message.error")).toHaveText(notFound);
        await expect(dialog.getByRole("radio")).toHaveCount(0);
        await expect(primary).toHaveText("Add feed");
        await expect(primary).toBeDisabled();

        await discover(page, "press.example");
        await expect(dialog.locator(".candidate-card")).toHaveCount(1);
        await discover(page, "r/castles");
        await expect(error).toContainText(redditEnded);
        await expect(primary).toHaveText("Add feed");
        await expect(primary).toBeDisabled();
      });

      test("a failed add keeps the dialog open and says why inside it", async ({
        page,
      }) => {
        const { dialog, added } = await openAddFeed(page, touch, {
          discover: [
            {
              status: 200,
              json: {
                candidates: [candidate(1, "The Press Room"), candidate(2)],
              },
            },
          ],
          add: [
            { status: 500, json: { error: "internal server error" } },
            {
              status: 400,
              json: {
                error: "A Feed carries up to 10 Tags.",
                kind: "too_many_tags",
              },
            },
            {
              status: 202,
              json: {
                feed: { ...feed, feed_id: "feed-1", title: "The Press Room" },
                created: true,
              },
            },
          ],
        });
        await discover(page, "press.example");
        const primary = dialog.locator("footer button.primary");
        await expect(primary).toBeEnabled();

        await press(touch, primary);
        const message = dialog.locator(".form-message.error");
        await expect(message).toHaveText(
          "Sema’s server failed to add the feed. Try again.",
        );
        await expect(message).toHaveAttribute("role", "alert");
        await expect(dialog).toBeVisible();
        await expect(page.getByText("Couldn’t add feed")).toHaveCount(0);

        await press(touch, primary);
        await expect(message).toHaveText("A Feed carries up to 10 Tags.");
        await expect(dialog).toBeVisible();

        // Choosing another candidate clears the message.
        await press(touch, dialog.getByRole("radio").nth(1));
        await expect(message).toHaveCount(0);

        await press(touch, primary);
        await expect(dialog).toBeHidden();
        expect(added).toHaveLength(3);
      });

      test("twenty candidates and a 120-character title fit the dialog", async ({
        page,
      }) => {
        const { dialog } = await openAddFeed(page, touch, {
          discover: [{ status: 200, json: { candidates: twenty } }],
        });
        await discover(page, "press.example");
        await expect(dialog.getByRole("radio")).toHaveCount(20);
        await expect.poll(() => overflowingParts(page)).toEqual([]);

        // The long title stays on one line, its descriptor beneath it.
        const first = dialog.locator(".candidate-card").first();
        const layout = await first.evaluate((card) => {
          const title = card.querySelector("strong") as HTMLElement;
          const descriptor = card.querySelector("small") as HTMLElement;
          const line = Number.parseFloat(getComputedStyle(title).lineHeight);
          return {
            oneLine:
              title.getBoundingClientRect().height <
              (Number.isNaN(line) ? 24 : line * 1.5),
            truncated: title.scrollWidth > title.clientWidth,
            beneath:
              descriptor.getBoundingClientRect().top >=
              title.getBoundingClientRect().bottom - 0.5,
          };
        });
        expect(layout).toEqual({
          oneLine: true,
          truncated: true,
          beneath: true,
        });

        // On a phone the primary reads "Add feed"; wider, it names the
        // choice and ends in an ellipsis if it must.
        const primary = dialog.locator("footer button.primary");
        if (width < phoneViewportMaxWidth)
          await expect(primary).toHaveText("Add feed");
        else await expect(primary).toHaveText(`Add ${longTitle}`);
      });
    });

// A discovery that answers after the address changed is dropped, so Add
// never adds the old address's Feed (#156).
test("a discovery that answers after the address changed is dropped", async ({
  page,
}) => {
  let release = () => {};
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  const { dialog, added } = await openAddFeed(page, false, {
    discover: [
      {
        status: 200,
        json: { candidates: [candidate(1, "Old Journal")] },
        hold: held,
      },
      { status: 200, json: { candidates: [candidate(2, "New Journal")] } },
    ],
    add: [
      {
        status: 202,
        json: {
          feed: { ...feed, feed_id: "feed-2", title: "New Journal" },
          created: true,
        },
      },
    ],
  });
  await discover(page, "old.example");
  await expect(
    dialog.getByRole("status", { name: "Finding feeds" }),
  ).toBeVisible();
  await discover(page, "new.example");
  const card = dialog.locator(".candidate-card");
  await expect(card).toContainText("New Journal");

  const stale = page.waitForResponse(
    (response) =>
      response.url().endsWith("/api/feeds/discover") &&
      response.request().postDataJSON()?.url === "old.example",
  );
  release();
  await stale;
  // Two frames, for the stale reply to land if the dialog took it.
  await page.evaluate(
    () =>
      new Promise((done) =>
        requestAnimationFrame(() => requestAnimationFrame(done)),
      ),
  );
  await expect(card).toContainText("New Journal");
  await dialog.locator("footer button.primary").click();
  await expect(dialog).toBeHidden();
  expect(added).toMatchObject([{ feed_url: candidate(2).feed_url }]);
});

// Enter in the address field after "Enter feed URL directly" adds the
// address, as the primary does, instead of discovering it again.
test("Enter adds a feed address entered directly", async ({ page }) => {
  const { dialog, added } = await openAddFeed(page, false, {
    discover: [{ status: 200, json: { candidates: [] } }],
    add: [
      {
        status: 202,
        json: { feed: { ...feed, feed_id: "feed-9" }, created: true },
      },
    ],
  });
  await discover(page, "press.example/feed.xml");
  await dialog.getByRole("button", { name: "Enter feed URL directly" }).click();
  await page.getByPlaceholder("example.com").press("Enter");
  await expect(dialog).toBeHidden();
  expect(added).toMatchObject([{ feed_url: "https://press.example/feed.xml" }]);
});

// A discovery the server fails says the server failed, not that the address
// is unreadable.
test("a discovery the server fails doesn't blame the address", async ({
  page,
}) => {
  const { dialog } = await openAddFeed(page, false, {
    discover: [{ status: 500, json: { error: "internal server error" } }],
  });
  await discover(page, "press.example");
  await expect(dialog.locator(".discovery-error .form-message")).toHaveText(
    "Sema’s server failed to look up that address. Try again.",
  );
});
