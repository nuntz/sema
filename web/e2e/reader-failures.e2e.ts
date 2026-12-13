import { stubGoogle } from "./google-stub";
import { stubGridAPI } from "./grid-header";
import { openReader } from "./reader";
import { expect, type Page, test } from "./test";

// When a step fails in the reader, the message names that step and what was
// lost (#207, R2-10, R2-11, R2-18; CODING_STANDARDS Web, "A failure message
// names the step that failed").

const feeds = [
  {
    feed_id: "review",
    title: "Review",
    url: "https://example.com/feed",
    connector: "rss",
    tags: [],
  },
];

const item = (id: string, fields: Record<string, unknown> = {}) => ({
  item_id: id,
  feed_id: "review",
  feed_title: "Review",
  connector: "rss",
  url: `https://example.com/${id}`,
  title: `Title of ${id}`,
  summary: `Summary of ${id}`,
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
  ...fields,
});

/** Opens the live grid holding `items` at `width`, then the reader on the
 * first of them, by a click on its cell. */
async function openOn(
  page: Page,
  items: ReturnType<typeof item>[],
  {
    width = 1280,
    answer,
  }: Pick<Parameters<typeof stubGridAPI>[1], "answer"> & {
    width?: number;
  } = {},
) {
  await page.setViewportSize({ width, height: 844 });
  await stubGridAPI(page, {
    feeds: () => feeds,
    counts: () => ({ review: { all: items.length, unread: items.length } }),
    items: () => items,
    answer,
  });
  await page.goto("/");
  await page.locator(`[data-item-id="${items[0].item_id}"] .cell-main`).click();
  await expect(openReader(page)).toBeVisible();
}

const toast = (page: Page) => page.locator(".link-toast");

/** Takes the page offline. Playwright's offline mode still answers routed
 * requests, so every request, the API's and the stored bodies', fails as a
 * lost connection does. */
async function goOffline(page: Page) {
  await page.context().setOffline(true);
  await page.route("**/*", (route) => route.abort("internetdisconnected"));
}

test.describe("offline, Try again names the step it retried", () => {
  test("on a failed extraction, Sema couldn’t be reached to read the Original again", async ({
    page,
  }) => {
    await openOn(page, [item("unextracted")]);
    const note = openReader(page).locator(".original-required");
    await expect(note.locator("p")).toHaveText(
      "Sema couldn't extract this page's text.",
    );
    await goOffline(page);
    await note.getByRole("button", { name: "Try again" }).click();
    await expect(toast(page)).toHaveText(
      "Couldn’t reach Sema to read the Original again.",
    );
    await expect(toast(page)).toHaveClass(/\berror\b/);
    await expect(page.getByText("Failed to fetch")).toHaveCount(0);
  });

  test("on a failed load, Sema couldn’t be reached to load the article again", async ({
    page,
  }) => {
    await page.route("**/e2e/unloaded-body.html", (route) =>
      route.fulfill({ status: 503, body: "" }),
    );
    await openOn(page, [
      item("unloaded", {
        has_body: true,
        body_url: "/e2e/unloaded-body.html",
      }),
    ]);
    const note = openReader(page).locator(".original-required");
    await expect(note.locator("p")).toHaveText("The article didn't load.");
    await goOffline(page);
    await note.getByRole("button", { name: "Try again" }).click();
    await expect(toast(page)).toHaveText(
      "Couldn’t reach Sema to load the article again.",
    );
    await expect(toast(page)).toHaveClass(/\berror\b/);
    // The note stays, with its Try again, for when the connection is back.
    await expect(note.getByRole("button", { name: "Try again" })).toBeVisible();
  });
});

test("a 401 on a Keep in the reader signs out and says the Keep wasn’t saved", async ({
  page,
}) => {
  await stubGoogle(page);
  let keeps = 0;
  await openOn(page, [item("kept")], {
    answer: async (_request, url, route) => {
      if (!url.pathname.endsWith("/heart")) return false;
      keeps++;
      await route.fulfill({ status: 401, json: {} });
      return true;
    },
  });
  await page.keyboard.press("f");
  await expect(page.locator(".gsi-stub-button")).toHaveCount(1);
  await expect(openReader(page)).toHaveCount(0);
  await expect(page.locator(".signin-reason")).toHaveText(
    "Your session ended, so this Keep wasn’t saved. Sign in to keep reading.",
  );
  await expect(page.locator(".signin-reason")).toHaveRole("status");
  expect(keeps).toBe(1);
});
