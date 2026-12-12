import { compactHeaderMaxWidth } from "../src/viewport";
import { itemCounts, type Profile, stubGridAPI } from "./grid-header";
import { expect, type Page, test } from "./test";

// The keyboard keeps its place across Scope changes (#193): a Scope change by
// key leaves focus on the Scope control, a dropped Scope can be brought back
// from the notice stack, and the picker opens on the current Scope.

const feeds = [
  {
    feed_id: "daily",
    title: "Daily",
    url: "https://example.com/feed",
    connector: "rss",
    tags: ["design"],
    muted: false,
    status: "ok",
    item_count: 2,
  },
  {
    feed_id: "wire",
    title: "Wire",
    url: "https://example.org/feed",
    connector: "rss",
    tags: ["tech"],
    muted: false,
    status: "ok",
    item_count: 1,
  },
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

const items = [
  item("Daily one", "daily"),
  item("Daily two", "daily"),
  item("Wire one", "wire"),
];

interface Stub {
  patches: Record<string, unknown>[];
  itemRequests: URL[];
}

/** Opens the live grid at `width`, remembering `profile`'s Scope, and records
 * every profile patch and grid request. */
async function openGrid(
  page: Page,
  width: number,
  profile: Profile = {},
): Promise<Stub> {
  const stub: Stub = { patches: [], itemRequests: [] };
  await stubGridAPI(page, {
    profile,
    feeds: () => feeds,
    counts: () => itemCounts(feeds),
    items: (url) => {
      stub.itemRequests.push(url);
      const tag = url.searchParams.get("tag");
      const feed = url.searchParams.get("feed");
      return items.filter((candidate) => {
        const source = feeds.find((one) => one.feed_id === candidate.feed_id);
        return (
          (!tag || source?.tags.includes(tag)) &&
          (!feed || candidate.feed_id === feed)
        );
      });
    },
    archive: () => [],
    answer: async (request, url, route) => {
      if (url.pathname === "/api/me" && request.method() === "PATCH") {
        stub.patches.push(request.postDataJSON());
        await route.fulfill({ status: 204 });
        return true;
      }
      return false;
    },
  });
  await page.setViewportSize({ width, height: 800 });
  await page.goto("/");
  await expect(page.locator("[data-item-id]").first()).toBeVisible();
  return stub;
}

/** The Scope control while unscoped: the header's Scope trigger, or below
 * 860px the Tag strip's `#`. */
const scopeTrigger = (page: Page) =>
  page.getByRole("button", { name: "Scope to a tag or feed", exact: true });

/** The Scope control while scoped: the header chip's body. */
const scopeChip = (page: Page, name: string) =>
  page.locator(".app-header").getByRole("button", {
    name: new RegExp(`^Scope to ${name}\\b`),
  });

test.use({ timezoneId: "America/Vancouver" });

for (const width of [1280, 390]) {
  test.describe(`at ${width}px, a Scope change by key keeps focus on the Scope control`, () => {
    test("after the chip's ×", async ({ page }) => {
      await openGrid(page, width, { tag_pref: "tech" });
      await page
        .locator(".app-header")
        .getByRole("button", { name: "Show all feeds" })
        .focus();
      await page.keyboard.press("Enter");
      await expect(page.locator('[data-item-id="Daily one"]')).toBeVisible();
      await expect(scopeTrigger(page)).toBeFocused();
    });

    test("after a picker choice by Enter", async ({ page }) => {
      await openGrid(page, width);
      await scopeTrigger(page).focus();
      await page.keyboard.press("Enter");
      const picker = page.getByRole("combobox", {
        name: "Scope to a tag or feed",
      });
      await expect(picker).toBeFocused();
      await picker.fill("tech");
      await page.keyboard.press("Enter");
      await expect(page.locator('[data-item-id="Daily one"]')).toHaveCount(0);
      await expect(scopeChip(page, "#tech")).toBeFocused();
    });
  });
}

test("at 390px, a Tag strip chip chosen by Enter leaves focus on the Scope chip", async ({
  page,
}) => {
  await openGrid(page, 390);
  await page
    .locator(".tag-strip")
    .getByRole("button", { name: /^Scope to #tech\b/ })
    .focus();
  await page.keyboard.press("Enter");
  await expect(page.locator('[data-item-id="Daily one"]')).toHaveCount(0);
  await expect(scopeChip(page, "#tech")).toBeFocused();
});

for (const width of [390, 1280]) {
  const compact = width < compactHeaderMaxWidth;
  test(`at ${width}px, Leave the Archive by key leaves focus on the ${compact ? "filter summary" : "order group"}`, async ({
    page,
  }) => {
    await openGrid(page, width);
    await page.keyboard.press("g");
    await page.keyboard.press("r");
    const leave = page
      .locator(".app-header")
      .getByRole("button", { name: "Leave the Archive", exact: true });
    await leave.focus();
    await page.keyboard.press("Enter");
    await expect(page.locator('[data-item-id="Daily one"]')).toBeVisible();
    const header = page.locator(".app-header");
    if (compact)
      await expect(
        header.getByRole("button", { name: /^Filter: / }),
      ).toBeFocused();
    else
      await expect(
        header
          .getByRole("radiogroup", { name: "Item order" })
          .getByRole("radio", { name: "Front Page" }),
      ).toBeFocused();
  });
}

for (const width of [1280, 390]) {
  test(`at ${width}px, the picker opens on the current Scope, marked, and Enter keeps it`, async ({
    page,
  }) => {
    // #tech sorts after #design, so a picker that opens on its first row
    // would pick #design.
    const stub = await openGrid(page, width, { tag_pref: "tech" });
    const requests = stub.itemRequests.length;
    await scopeChip(page, "#tech").focus();
    await page.keyboard.press("Enter");
    const picker = page.getByRole("combobox", {
      name: "Scope to a tag or feed",
    });
    await expect(picker).toBeFocused();
    const tech = page.getByRole("option", { name: /^tech\b/ });
    await expect(picker).toHaveAttribute(
      "aria-activedescendant",
      (await tech.getAttribute("id")) ?? "",
    );
    await expect(tech).toHaveAttribute("aria-selected", "true");
    await expect(page.getByRole("option", { selected: true })).toHaveCount(1);
    await expect(tech.locator(".icon")).toBeVisible();

    await page.keyboard.press("Enter");
    await expect(picker).toHaveCount(0);
    await expect(scopeChip(page, "#tech")).toBeFocused();
    expect(stub.itemRequests.length).toBe(requests);
    expect(stub.patches).toEqual([]);
  });
}
