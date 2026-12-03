import type { Feed, FeedCandidate } from "../src/types";
import { compactHeaderMaxWidth, phoneViewportMaxWidth } from "../src/viewport";
import {
  animationsFinished,
  animationTimeline,
  startedAnimations,
} from "./animations";
import { expectTabWraps } from "./focus";
import { activateStandalone, simulateSafeArea } from "./standalone";
import { expect, type Locator, type Page, test } from "./test";

test.use({ timezoneId: "UTC" });

const now = new Date("2026-09-13T12:00:00Z");
const fixtures: Feed[] = Array.from({ length: 320 }, (_, index) => ({
  feed_id: `feed-${index}`,
  title:
    index < 3
      ? ["A List Apart", "Architecture Notes", "Astronomy Journal"][index]
      : `Journal ${String(index).padStart(3, "0")}`,
  url: `https://journal-${index}.example/feed`,
  site_url: index === 10 ? "https://journal-10.example/" : undefined,
  connector: "rss",
  tags: [index % 2 ? "design" : "technology", `topic-${index % 8}`],
  muted: index === 4,
  hide_shorts: false,
  always_generate: index === 0,
  fetch_interval_h: index === 1 ? 1 : 24,
  cadence_pin_h: index === 7 ? null : index === 1 ? 1 : 24,
  effective_cadence_h: index === 1 ? 1 : 24,
  link_feed: index === 7,
  link_item_count: index === 7 ? 400 : 0,
  extraction_success_rate: index === 10 ? 0.92 : undefined,
  average_extract_quality: index === 10 ? 0.81 : undefined,
  last_fetch_at: index === 5 ? undefined : now.toISOString(),
  last_error: index < 3 ? "HTTP 503 Service Unavailable" : undefined,
  error_count: index < 3 ? 12 : index === 6 ? 3 : index === 3 ? 1 : 0,
  next_fetch_at: "",
  prior: index === 10 ? 0.05 : 0,
  prior_signals: index === 10 ? 14 : 0,
  status:
    index < 3 || index === 6
      ? "broken"
      : index === 3
        ? "slowed"
        : index === 4
          ? "muted"
          : "ok",
  item_count: 400,
  extraction_sample: 0,
}));

/** What Add feed finds at any address. */
const discovered: FeedCandidate = {
  feed_url: "https://new-journal.example/feed",
  title: "New Journal",
  type: "rss",
  connector: "rss",
  item_count: 12,
};

async function openManager(
  page: Page,
  options: {
    failDelete?: boolean;
    failRetry?: boolean;
    /** Holds each retry until `state.releaseRetry()`. */
    holdRetry?: boolean;
    emptyCounts?: boolean;
    failCounts?: boolean;
    redditFeed?: boolean;
    /** The Feeds to serve in place of `fixtures`. */
    feeds?: Feed[];
    /** Fails this many PATCHes, the first ones, with a 500. */
    failPatches?: number;
    /** Holds each PATCH until `state.releasePatches()`. */
    holdPatches?: boolean;
    /** Fails the Feeds requests once a Feed has been deleted. */
    failFeedsAfterDelete?: boolean;
    /** Fails the Feeds requests once a Feed has been patched. */
    failFeedsAfterPatch?: boolean;
    /** Holds the Settings view's Feeds requests until `state.releaseFeeds()`,
     * opening Settings without waiting for its rows. */
    holdFeeds?: boolean;
    failRecompute?: boolean;
  } = {},
) {
  let feeds = (options.feeds ?? fixtures).map((feed) =>
    options.redditFeed && feed.feed_id === "feed-8"
      ? {
          ...feed,
          connector: "reddit" as const,
          url: "https://www.reddit.com/r/castles/top.rss?t=day",
        }
      : { ...feed },
  );
  const state = {
    counts: [] as string[],
    retries: [] as string[],
    deletes: [] as string[],
    restored: [] as Record<string, unknown>[],
    patches: [] as Record<string, unknown>[],
    activeRetries: 0,
    maxRetries: 0,
    releaseRetry: () => {},
    feedRequests: 0,
    heldFeeds: [] as (() => void)[],
    releaseFeeds: () => {},
    recomputes: 0,
    /** The Feeds requests made after a delete. */
    feedsAfterDelete: 0,
    heldPatches: [] as (() => void)[],
    releasePatches: () => {},
  };
  state.releasePatches = () => {
    for (const release of state.heldPatches.splice(0)) release();
  };
  state.releaseFeeds = () => {
    for (const release of state.heldFeeds.splice(0)) release();
  };
  await page.clock.setFixedTime(now);
  await page.addInitScript(() => localStorage.setItem("sema.signed-in", "1"));
  await page.route("**/api/**", async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const path = url.pathname;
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
          model: { explicit_count: 340, implicit_count: 12840 },
        },
      });
    if (path === "/api/ranking/recompute") {
      state.recomputes++;
      return route.fulfill(
        options.failRecompute
          ? { status: 500, json: { error: "Recompute unavailable" } }
          : {
              json: { model: { explicit_count: 340, implicit_count: 12840 } },
            },
      );
    }
    if (path === "/api/feeds/counts") {
      state.counts.push(url.search);
      if (options.failCounts)
        return route.fulfill({
          status: 500,
          json: { error: "Counts unavailable" },
        });
      const empty = options.emptyCounts;
      return route.fulfill({
        json: {
          feeds: empty
            ? {}
            : Object.fromEntries(
                feeds
                  .filter(
                    (feed) =>
                      ![
                        "feed-0",
                        "feed-1",
                        "feed-2",
                        "feed-4",
                        "feed-319",
                      ].includes(feed.feed_id),
                  )
                  .map((feed) => [
                    feed.feed_id,
                    {
                      all: 400,
                      unread:
                        feed.feed_id === "feed-6"
                          ? 0
                          : Number(feed.feed_id.slice(5)) + 1,
                    },
                  ]),
              ),
        },
      });
    }
    if (path === "/api/feeds" && request.method() === "GET") {
      // The first request is the grid's; Settings asks again.
      if (options.holdFeeds && ++state.feedRequests > 1)
        await new Promise<void>((release) => state.heldFeeds.push(release));
      if (state.deletes.length) state.feedsAfterDelete++;
      if (options.failFeedsAfterPatch && state.patches.length)
        return route.fulfill({
          status: 500,
          json: { error: "Feeds unavailable" },
        });
      if (options.failFeedsAfterDelete && state.deletes.length)
        return route.fulfill({
          status: 500,
          json: { error: "Feeds unavailable" },
        });
      return route.fulfill({ json: { feeds } });
    }
    if (path.endsWith("/retry")) {
      const id = path.split("/")[3];
      state.retries.push(id);
      if (options.holdRetry)
        await new Promise<void>((release) => {
          state.releaseRetry = release;
        });
      state.activeRetries++;
      state.maxRetries = Math.max(state.maxRetries, state.activeRetries);
      const failing = options.failRetry && id === "feed-1";
      if (!failing)
        feeds = feeds.map((feed) =>
          feed.feed_id === id
            ? {
                ...feed,
                status: "ok",
                error_count: 0,
                last_status: "queued",
                next_fetch_at: now.toISOString(),
              }
            : feed,
        );
      await route.fulfill({
        status: failing ? 500 : 202,
        json: failing
          ? { error: "Retry unavailable" }
          : feeds.find((feed) => feed.feed_id === id),
      });
      state.activeRetries--;
      return;
    }
    if (request.method() === "DELETE") {
      const id = path.split("/")[3];
      state.deletes.push(id);
      if (options.failDelete && id === "feed-1")
        return route.fulfill({
          status: 500,
          json: { error: "Removal unavailable" },
        });
      feeds = feeds.filter((feed) => feed.feed_id !== id);
      return route.fulfill({ status: 204 });
    }
    if (path === "/api/feeds/discover")
      return route.fulfill({ json: { candidates: [discovered] } });
    if (path === "/api/feeds" && request.method() === "POST") {
      const body = request.postDataJSON();
      state.restored.push(body);
      const original =
        body.feed_url === discovered.feed_url
          ? { ...fixtures[10], feed_id: "feed-new", title: discovered.title }
          : fixtures.find((feed) => feed.url === body.feed_url);
      if (!original) throw new Error("Unknown fixture restore");
      feeds.push(original);
      return route.fulfill({ json: { feed: original } });
    }
    if (path.startsWith("/api/feeds/") && request.method() === "PATCH") {
      const patch = request.postDataJSON();
      state.patches.push(patch);
      if (options.holdPatches)
        await new Promise<void>((release) => state.heldPatches.push(release));
      if (state.patches.length <= (options.failPatches ?? 0))
        return route.fulfill({
          status: 500,
          json: { error: "Update unavailable" },
        });
      feeds = feeds.map((feed) =>
        feed.feed_id === path.split("/")[3]
          ? {
              ...feed,
              ...patch,
              // Unmuting queues a fetch, as feedstatus.Unmute does.
              ...(patch.muted === false
                ? {
                    status: "ok",
                    last_status: "queued",
                    next_fetch_at: now.toISOString(),
                  }
                : {}),
              ...(Object.hasOwn(patch, "fetch_interval_h")
                ? {
                    cadence_pin_h: patch.fetch_interval_h,
                    fetch_interval_h: patch.fetch_interval_h ?? 24,
                    effective_cadence_h: patch.fetch_interval_h ?? 24,
                  }
                : {}),
            }
          : feed,
      );
      return route.fulfill({
        json: feeds.find((feed) => feed.feed_id === path.split("/")[3]),
      });
    }
    if (path === "/api/items")
      return route.fulfill({ json: { items: [], next_cursor: null } });
    return route.fulfill({ json: {} });
  });
  await page.goto("/");
  // Feeds with nothing live show the Live Window state (#94).
  await expect(
    page.getByRole("heading", { name: "Nothing in the Live Window" }),
  ).toBeVisible();
  await expect.poll(() => state.counts.length).toBe(1);
  await page.keyboard.press("g");
  await page.keyboard.press("s");
  if (options.holdFeeds) {
    await expect(page.locator(".feeds-view")).toBeVisible();
    return state;
  }
  await expect(page.locator(".feed-manage-row")).toHaveCount(feeds.length);
  if (!options.failCounts && !options.feeds)
    await expect(page.locator(".feed-filters")).toContainText(
      options.emptyCounts ? "Quiet this week 319" : "Quiet this week 4",
    );
  return state;
}

const hour = 3_600_000;
const at = (offset: number) => new Date(now.getTime() + offset).toISOString();
/** The fixtures with a 404 Feed, a Feed Refused for over a week and one
 * Refused for a day, as the API sends them. */
const failingFixtures = (): Feed[] =>
  fixtures.map((feed) => {
    if (feed.feed_id === "feed-0")
      return {
        ...feed,
        last_error: "feed returned HTTP 404",
        next_fetch_at: at(18 * hour),
      };
    if (feed.feed_id === "feed-1" || feed.feed_id === "feed-2")
      return {
        ...feed,
        status: "broken",
        error_count: 0,
        last_error: undefined,
        last_status: "feed returned HTTP 429",
        refused_since: at(-(feed.feed_id === "feed-1" ? 194 : 26) * hour),
        next_fetch_at: at(3 * hour),
      };
    return feed;
  });
const alarm = { dark: "rgb(255, 95, 109)", light: "rgb(200, 50, 63)" };

// A failing row names its cause and age in one line, "domain · cause · age",
// and its accessible name says the cause (#158).
for (const width of [390, 1280])
  for (const theme of ["dark", "light"] as const)
    test.describe(() => {
      test.use({ hasTouch: width < phoneViewportMaxWidth });
      test(`a failing row names its cause and age at ${width}px (${theme})`, async ({
        page,
      }) => {
        await page.setViewportSize({ width, height: 900 });
        await page.emulateMedia({ colorScheme: theme });
        await openManager(page, { feeds: failingFixtures() });
        const row = (title: string) =>
          page.locator(".feed-manage-row").filter({ hasText: title });
        const facts = (title: string) => row(title).locator(".feed-row-facts");
        await expect(facts("A List Apart")).toHaveText(
          "journal-0.example · 404 · 8d",
        );
        await expect(facts("Architecture Notes")).toHaveText(
          "journal-1.example · refused · 8d",
        );
        await expect(facts("Astronomy Journal")).toHaveText(
          "journal-2.example · refused · 1d",
        );
        await expect(facts("Journal 003")).toHaveText(
          "journal-3.example · slowed · now",
        );
        await expect(facts("Journal 004")).toHaveText(
          "journal-4.example · muted",
        );
        await expect(facts("Journal 005")).toHaveText(
          "journal-5.example · never fetched",
        );
        await expect(facts("Journal 008")).toHaveText(
          "journal-8.example · just now",
        );
        await expect(
          page.getByRole("button", {
            name: "A List Apart, broken: 404 Not Found for 8 days",
            exact: true,
          }),
        ).toBeVisible();
        await expect(
          page.getByRole("button", {
            name: "Astronomy Journal, refused for 1 day",
            exact: true,
          }),
        ).toBeVisible();
        await expect(
          page.getByRole("button", {
            name: "Journal 005, never fetched",
            exact: true,
          }),
        ).toBeVisible();

        // Broken is drawn in Alarm; Refused, even once broken, stays neutral.
        const cause = (title: string) => row(title).locator(".feed-cause");
        await expect(cause("A List Apart")).toHaveCSS("color", alarm[theme]);
        expect(Object.values(alarm)).not.toContain(
          await cause("Astronomy Journal").evaluate(
            (el) => getComputedStyle(el).color,
          ),
        );
        // No row carries a Feed Status badge.
        await expect(page.locator(".feeds-view .feed-status")).toHaveCount(0);

        // A Feed broken by refusals still needs attention, and one Refused
        // for over a week is in the long-broken banner.
        await expect(page.locator(".feed-triage")).toContainText(
          "2 feeds have been failing for over a week.",
        );
        await page
          .getByRole("button", { name: "Needs attention 5", exact: true })
          .click();
        await expect(row("Architecture Notes")).toHaveCount(1);
        await expect(row("Astronomy Journal")).toHaveCount(1);
      });
    });

const bone = ["rgb(232, 230, 225)", "rgb(74, 67, 57)"];

// The drawer of a Feed that isn't fetching cleanly leads with what happened,
// for how long and when Sema tries again, with Retry and Remove beside it and
// the raw error under Details (#158).
for (const width of [390, 1280])
  for (const theme of ["dark", "light"] as const)
    test.describe(() => {
      const input = width < phoneViewportMaxWidth ? "touch" : "mouse";
      test.use({ hasTouch: input === "touch" });
      test(`the drawer leads a failing Feed with what happened at ${width}px (${theme})`, async ({
        page,
      }) => {
        await page.setViewportSize({ width, height: 900 });
        await page.emulateMedia({ colorScheme: theme });
        await openManager(page, { feeds: failingFixtures() });

        const { drawer } = await openDrawer(page, input, "A List Apart");
        const block = drawer.locator(".feed-status-block");
        await expect(block.locator("p")).toHaveText(
          "Broken for 8 days. The address answered 404 Not Found on the last 12 fetches · next try in 18h.",
        );
        // It leads: nothing but the header comes before it.
        await expect
          .poll(() =>
            block.evaluate((el) =>
              el.previousElementSibling?.matches(".feed-drawer > header"),
            ),
          )
          .toBe(true);
        const retry = block.getByRole("button", { name: "Retry now" });
        await expect(retry).toBeVisible();
        await expect(
          block.getByRole("button", { name: "Remove feed", exact: true }),
        ).toBeVisible();
        const retryInk = await retry.evaluate((el) => {
          const style = getComputedStyle(el);
          return [style.color, style.borderTopColor];
        });
        for (const ink of retryInk) expect(bone).not.toContain(ink);
        // The raw error waits under Details.
        const details = drawer.locator("details", { hasText: "Details" });
        await expect(details.locator("code")).toBeHidden();
        await pressWith(input, details.locator("summary"));
        await expect(details.locator("code")).toHaveText(
          "feed returned HTTP 404",
        );
        await expect(drawer).not.toContainText("LAST ERROR");
        await pressWith(
          input,
          drawer.getByRole("button", { name: "Close feed details" }),
        );
        await expect(drawer).toHaveCount(0);

        const refused = (await openDrawer(page, input, "Astronomy Journal"))
          .drawer;
        await expect(refused.locator(".feed-status-block p")).toHaveText(
          "Refused for 1 day. The site is turning Sema away, so Sema keeps asking on its own · next try in 3h.",
        );
        await expect(refused).not.toContainText(/error/i);
        await pressWith(
          input,
          refused.getByRole("button", { name: "Close feed details" }),
        );
        await expect(refused).toHaveCount(0);

        // A muted Feed offers no Retry, and Remove stays at the end.
        const muted = (await openDrawer(page, input, "Journal 004")).drawer;
        await expect(muted.locator(".feed-status-block")).toHaveText(
          "Muted. Sema isn’t fetching it.",
        );
        await expect(muted.getByRole("button", { name: /Retry/ })).toHaveCount(
          0,
        );
        await expect(
          muted.getByRole("button", { name: "Remove feed", exact: true }),
        ).toBeVisible();
      });
    });

// "LAST ERROR" broke words anywhere in a 48px box, "HTT / P 404" (#158).
test.describe(() => {
  test.use({ hasTouch: true });
  test("Details wraps the raw error at word boundaries at 320px", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 320, height: 800 });
    const raw =
      'Get "https://journal-0.example/feed": feed returned HTTP 404 after following 2 redirects from the old address';
    await openManager(page, {
      feeds: failingFixtures().map((feed) =>
        feed.feed_id === "feed-0" ? { ...feed, last_error: raw } : feed,
      ),
    });
    const { drawer } = await openDrawer(page, "touch", "A List Apart");
    const details = drawer.locator("details", { hasText: "Details" });
    await details.locator("summary").tap();
    const code = details.locator("code");
    await expect(code).toHaveText(raw);
    const wrapping = await code.evaluate((el) => {
      const text = el.firstChild as Text;
      const lines = new Set<number>();
      const split: string[] = [];
      // A word here is a run of letters and digits: a URL may still break
      // after its slashes, as text does, but "HTTP" never splits.
      for (const match of text.data.matchAll(/[A-Za-z0-9]+/g)) {
        const range = document.createRange();
        range.setStart(text, match.index);
        range.setEnd(text, match.index + match[0].length);
        const tops = new Set(
          [...range.getClientRects()].map((rect) => Math.round(rect.top)),
        );
        if (tops.size > 1) split.push(match[0]);
        for (const top of tops) lines.add(top);
      }
      return { lines: lines.size, split };
    });
    // It wraps, and never inside a word.
    expect(wrapping.lines).toBeGreaterThan(1);
    expect(wrapping.split).toEqual([]);
  });
});

for (const width of [1280, 400]) {
  test(`large feed manager at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    const state = await openManager(page);
    expect(state.counts).toEqual([""]);
    const first = page.locator(".feed-manage-row").first();
    const chips = page.locator(".feed-filters");
    await expect
      .poll(() =>
        chips.evaluate((el) =>
          [...el.querySelectorAll("button")].every(
            (button) =>
              button.offsetTop === el.querySelector("button")?.offsetTop,
          ),
        ),
      )
      .toBe(true);
    await expect(first.locator(".feed-row-facts")).toHaveText(
      "journal-0.example · 503 · 8d",
    );
    await expect(first).toHaveAccessibleName(
      "A List Apart, broken: 503 Service Unavailable for 8 days",
    );
    await expect(page.locator(".feed-triage")).toContainText(
      "3 feeds have been failing for over a week.",
    );
    const underThreshold = page
      .locator(".feed-manage-row")
      .filter({ hasText: "Journal 006" });
    await expect(underThreshold.locator(".feed-row-facts")).toHaveText(
      "journal-6.example · broken · 6h",
    );
    await expect
      .poll(() =>
        page
          .locator(".feeds-view")
          .evaluate((el) => el.scrollWidth <= el.clientWidth),
      )
      .toBe(true);
    await expect
      .poll(() =>
        page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
      )
      .toBe(true);
    await expect
      .poll(() =>
        first.locator(".feed-row-facts").evaluate((el) => {
          const r = el.getBoundingClientRect();
          return r.left >= 16 && r.right <= innerWidth - 16;
        }),
      )
      .toBe(true);
    const attention = page.getByRole("button", {
      name: "Needs attention 5",
      exact: true,
    });
    await attention.click();
    await expect(attention).toBeFocused();
    await expect(attention).toHaveAttribute("aria-pressed", "true");
    await expect(page.locator(".feed-manage-row")).toHaveCount(5);
    const search = page.getByRole("searchbox", { name: "Search feeds" });
    await search.fill("No matching title");
    await expect(page.locator(".feed-empty")).toContainText(
      "No feeds match this filter.",
    );
    await expect(attention).toHaveText("Needs attention 5");
    await page
      .getByRole("button", { name: "Clear filter", exact: true })
      .click();
    await expect(
      page.getByRole("button", { name: "All 320", exact: true }),
    ).toHaveAttribute("aria-pressed", "true");
    await search.press("Escape");
    await expect(search).toHaveValue("");
    await expect(page.locator(".feed-manage-row")).toHaveCount(320);
    await attention.click();
    await attention.click();
    await expect(page.locator(".feed-manage-row")).toHaveCount(320);
    const sort = page.getByRole("combobox", { name: "Sort feeds" });
    // No order ranks the list by unread count or Feed Lean (#158).
    await expect(sort.locator("option")).toHaveText([
      "Title (A–Z)",
      "Quietest this week",
      "Last update",
      "Errors first",
      "Extraction",
    ]);
    await sort.selectOption("extraction");
    await expect(page.locator(".feed-manage-row").first()).toContainText(
      "Journal 010",
    );
    await sort.selectOption("quietest");
    await expect(page.locator(".feed-manage-row").first()).toContainText(
      "A List Apart",
    );
    await page
      .getByRole("button", { name: "Quiet this week 4", exact: true })
      .click();
    await expect(page.locator(".feed-manage-row")).toHaveCount(4);
    await page.locator(".feed-manager-title button").click();
    await expect(attention).toHaveAttribute("aria-pressed", "true");
    await page
      .locator(".feed-triage")
      .getByRole("button", { name: "Show", exact: true })
      .click();
    await expect(
      page.getByRole("combobox", { name: "Sort feeds" }),
    ).toHaveValue("errors");
  });
}

test("triage removal confirms, handles partial failure and restores every removed feed", async ({
  page,
}) => {
  const state = await openManager(page, { failDelete: true });
  const triage = page.locator(".feed-triage");
  await triage.getByRole("button", { name: "Remove all", exact: true }).click();
  expect(state.deletes).toEqual([]);
  await triage.getByRole("button", { name: "Cancel", exact: true }).click();
  expect(state.deletes).toEqual([]);
  await triage.getByRole("button", { name: "Remove all", exact: true }).click();
  await triage
    .getByRole("button", { name: "Confirm removal", exact: true })
    .click();
  await expect(page.locator(".feed-undo")).toContainText("2 feeds removed");
  await expect(page.locator(".feed-manage-row")).toHaveCount(318);
  await expect(triage).toContainText(
    "1 feed has been failing for over a week.",
  );
  await page.getByRole("button", { name: "Undo", exact: true }).click();
  await expect(page.locator(".feed-manage-row")).toHaveCount(320);
  expect(state.restored.map((body) => body.feed_url).sort()).toEqual([
    fixtures[0].url,
    fixtures[2].url,
  ]);
  expect(state.patches).toContainEqual({
    muted: false,
    always_generate: true,
    fetch_interval_h: 24,
  });
  expect(state.patches).toHaveLength(2);
});

for (const failRetry of [false, true]) {
  test(`retry settles each long-broken feed and refetches (failure: ${failRetry})`, async ({
    page,
  }) => {
    const state = await openManager(page, { failRetry });
    await page
      .locator(".feed-triage")
      .getByRole("button", { name: "Retry all", exact: true })
      .click();
    await expect
      .poll(() => state.retries)
      .toEqual(["feed-0", "feed-1", "feed-2"]);
    await expect(page.locator(".link-toast")).toHaveText(
      failRetry
        ? "Retry queued for 2 feeds · couldn’t queue 1"
        : "Retry queued for 3 feeds",
    );
    expect(state.maxRetries).toBe(1);
    await expect(page.locator(".feed-triage")).toHaveCount(failRetry ? 1 : 0);
  });
}

test("empty loaded counts are zero without another request", async ({
  page,
}) => {
  const state = await openManager(page, { emptyCounts: true });
  const { drawer } = await openDrawer(page, "mouse", "Journal 010");
  await expect(drawer.locator(".drawer-unread")).toHaveText("0");
  expect(state.counts.filter((query) => !query)).toHaveLength(1);
  expect(state.counts.filter((query) => query)).toHaveLength(0);
});

test("single-feed removal uses the same undo restoration", async ({ page }) => {
  const state = await openManager(page);
  await page.locator(".feed-manage-row").first().click();
  const drawer = page.getByRole("dialog");
  await drawer
    .getByRole("button", { name: "Remove feed", exact: true })
    .click();
  await drawer.getByRole("button", { name: "Remove", exact: true }).click();
  await expect(page.locator(".feed-undo")).toContainText("Feed removed");
  await page.getByRole("button", { name: "Undo", exact: true }).click();
  await expect(page.locator(".feed-manage-row")).toHaveCount(320);
  expect(state.restored).toHaveLength(1);
  expect(state.restored[0]).toMatchObject({
    feed_url: fixtures[0].url,
    tags: fixtures[0].tags,
  });
  expect(state.patches).toEqual([
    { muted: false, always_generate: true, fetch_interval_h: 24 },
  ]);
});

// In the installed iOS app the home indicator covers the bottom 34px (#161):
// each phone sheet adds the inset under its last control, and the Feed
// removal Undo sits in the notice stack, which clears it.
test.describe("phone sheets and the Feed Undo clear the home indicator", () => {
  test.use({ hasTouch: true });
  const inset = 34;
  // How far the lowest of `controls` ends under the home indicator's top
  // edge, once `sheet` is scrolled to its end; 0 or less clears it.
  const overlap = async (controls: Locator, sheet?: Locator) => {
    await sheet?.evaluate((element) => {
      element.scrollTop = element.scrollHeight;
    });
    await animationsFinished(controls.page().locator("html"), {
      subtree: true,
    });
    return controls.evaluateAll(
      (elements, inset) =>
        Math.max(
          ...elements.map((element) => element.getBoundingClientRect().bottom),
        ) -
        (innerHeight - inset),
      inset,
    );
  };
  for (const width of [320, 390])
    for (const theme of ["dark", "light"] as const)
      test.describe(`at ${width}px, ${theme}`, () => {
        test.use({ viewport: { width, height: 844 }, colorScheme: theme });

        test("the drawer's last controls and the Undo", async ({ page }) => {
          const state = await openManager(page);
          await simulateSafeArea(page, { top: 47, bottom: inset });
          await activateStandalone(page);
          await page.locator(".feed-manage-row").first().tap();
          const drawer = page.locator(".feed-drawer");
          const actions = drawer.locator(".drawer-actions button");
          await expect(actions.last()).toBeVisible();
          expect(await overlap(actions, drawer)).toBeLessThanOrEqual(0);

          await drawer
            .getByRole("button", { name: "Remove feed", exact: true })
            .tap();
          await expect(
            drawer.getByRole("button", { name: "Remove", exact: true }),
          ).toBeVisible();
          expect(await overlap(actions, drawer)).toBeLessThanOrEqual(0);

          await drawer
            .getByRole("button", { name: "Remove", exact: true })
            .tap();
          const undo = page.locator(".feed-undo");
          await expect(undo).toContainText("Feed removed");
          await expect(page.locator(".feed-manage-row")).toHaveCount(319);
          expect(await overlap(undo)).toBeLessThanOrEqual(0);

          await undo.getByRole("button", { name: "Undo", exact: true }).tap();
          await expect(page.locator(".feed-manage-row")).toHaveCount(320);
          expect(state.restored).toHaveLength(1);
          expect(state.restored[0]).toMatchObject({
            feed_url: fixtures[0].url,
          });
        });

        test("Add feed's Cancel", async ({ page }) => {
          await openManager(page);
          await simulateSafeArea(page, { top: 47, bottom: inset });
          await activateStandalone(page);
          await page.getByRole("button", { name: "Add feed" }).tap();
          const dialog = page.locator(".add-feed-dialog");
          const cancel = dialog.getByRole("button", {
            name: "Cancel",
            exact: true,
          });
          await expect(cancel).toBeVisible();
          expect(await overlap(cancel, dialog)).toBeLessThanOrEqual(0);
        });
      });
});

// The drawer and Add feed keep Tab inside with keepTabInside (#155): Add
// feed had no Tab loop, so Tab walked out into the page behind it.
test("the Feeds drawer keeps Tab inside it", async ({ page }) => {
  await openManager(page);
  await page
    .locator(".feed-manage-row")
    .filter({ hasText: "Journal 003" })
    .click();
  const drawer = page.getByRole("dialog");
  await expectTabWraps(
    page,
    drawer.getByRole("button", { name: "Close feed details" }),
    // Retry and Remove lead in the status block; Mute ends the drawer.
    drawer.getByRole("checkbox", { name: /Mute feed/ }),
  );
});

test("Add feed keeps Tab inside it, past its disabled Add", async ({
  page,
}) => {
  await openManager(page);
  await page.getByRole("button", { name: "Add feed" }).click();
  const dialog = page.getByRole("dialog", { name: "Add feed" });
  await expect(
    dialog.getByRole("button", { name: "Add feed", exact: true }),
  ).toBeDisabled();
  await expectTabWraps(
    page,
    dialog.getByRole("button", { name: "Close add feed" }),
    dialog.getByRole("button", { name: "Cancel", exact: true }),
  );
});

// Reddit ended its public feeds (ADR 0009): a Reddit Feed still present until
// the removal backfill has the drawer every other Feed has, with no sort
// picker or Collect.
test("a Reddit Feed's drawer has Cadence and no sort picker", async ({
  page,
}) => {
  const state = await openManager(page, { redditFeed: true });
  await page
    .locator(".feed-manage-row")
    .filter({ hasText: "Journal 008" })
    .click();
  const drawer = page.getByRole("dialog");
  const cadence = drawer.getByRole("group", { name: "CADENCE" });
  await expect(cadence).toBeVisible();
  await expect(drawer.getByText("Collect", { exact: true })).toHaveCount(0);
  for (const sort of ["Hot", "Top · day", "New"])
    await expect(
      drawer.getByRole("button", { name: sort, exact: true }),
    ).toHaveCount(0);
  await expect(
    drawer.getByRole("button", { name: "Remove feed", exact: true }),
  ).toBeVisible();
  await cadence.getByRole("button", { name: "3h", exact: true }).click();
  await expect(
    cadence.getByRole("button", { name: "3h", exact: true }),
  ).toHaveClass(/active/);
  expect(state.patches).toEqual([{ fetch_interval_h: 3 }]);
});

test("switching from Today requests all-time counts and restores window counts on return", async ({
  page,
}) => {
  const state = await openManager(page);
  await page.getByRole("searchbox", { name: "Search feeds" }).press("Escape");
  await page.keyboard.press("Escape");
  await expect(
    page.getByRole("heading", { name: "Nothing in the Live Window" }),
  ).toBeVisible();
  await page.keyboard.press("g");
  await page.keyboard.press("t");
  await expect
    .poll(() =>
      state.counts.some(
        (query) =>
          new URLSearchParams(query).get("fetched_from") ===
          "2026-09-13T00:00:00.000Z",
      ),
    )
    .toBe(true);
  const before = state.counts.length;
  await page.keyboard.press("g");
  await page.keyboard.press("s");
  const { drawer } = await openDrawer(page, "mouse", "Journal 010");
  await expect(drawer.locator(".drawer-unread")).toHaveText("11");
  await page.keyboard.press("Escape");
  await expect(drawer).toHaveCount(0);
  expect(state.counts.slice(before).filter((query) => !query)).toHaveLength(1);
  const after = state.counts.length;
  await page.getByRole("searchbox", { name: "Search feeds" }).press("Escape");
  await page.keyboard.press("Escape");
  await expect
    .poll(() =>
      state.counts
        .slice(after)
        .some(
          (query) =>
            new URLSearchParams(query).get("fetched_from") ===
            "2026-09-13T00:00:00.000Z",
        ),
    )
    .toBe(true);
});

test("failed counts stay unavailable instead of making every feed quiet", async ({
  page,
}) => {
  await openManager(page, { failCounts: true });
  await expect(
    page.getByRole("button", { name: /Quiet this week/ }),
  ).toHaveCount(0);
  const rows = page.locator(".feed-manage-row strong");
  const titles = await rows.allTextContents();
  await page
    .getByRole("combobox", { name: "Sort feeds" })
    .selectOption("quietest");
  await expect(rows).toHaveText(titles);
  // The drawer says the count is unavailable rather than none.
  const { drawer } = await openDrawer(page, "mouse", "Journal 010");
  await expect(drawer.locator(".drawer-unread")).toHaveText("unavailable");
});

// The list shows facts, not debt or a score: a row carries no unread count
// or Feed Lean, and the drawer says both in words (#158).
for (const width of [390, 1280])
  test.describe(() => {
    const input = width < phoneViewportMaxWidth ? "touch" : "mouse";
    test.use({ hasTouch: input === "touch" });
    test(`the drawer, not the row, says the unread count, Feed Lean and Extraction at ${width}px`, async ({
      page,
    }) => {
      await page.setViewportSize({ width, height: 900 });
      await openManager(page);
      const row = page
        .locator(".feed-manage-row")
        .filter({ hasText: "Journal 010" });
      await expect(row).not.toContainText("11");
      await expect(row).not.toContainText("0.05");
      await expect(page.locator(".feeds-view")).not.toContainText(/prior/i);

      const { drawer } = await openDrawer(page, input, "Journal 010");
      await expect(drawer.locator(".drawer-unread")).toHaveText("11");
      await expect(drawer).toContainText(
        "Your Signals lift this Feed slightly · 14 in 90 days",
      );
      await expect(drawer).toContainText("Bodies extracted for 92% of Items");
      await expect(drawer).not.toContainText("0.81");
      await expect(page.locator(".feeds-view")).not.toContainText(/prior/i);
      // The Extraction sentence isn't clipped.
      const extraction = drawer.getByText("Bodies extracted for 92% of Items");
      await expect
        .poll(() =>
          extraction.evaluate(
            (el) =>
              el.scrollWidth <= el.clientWidth &&
              el.getBoundingClientRect().right <=
                (el.closest(".feed-drawer")?.getBoundingClientRect().right ??
                  0),
          ),
        )
        .toBe(true);
    });
  });

test("Auto Cadence round-trips and Link Feed rows carry a badge", async ({
  page,
}) => {
  const state = await openManager(page);
  const row = page
    .locator(".feed-manage-row")
    .filter({ hasText: "Journal 007" });
  await expect(row).toContainText("Link Feed");
  await row.click();
  const cadence = page.getByRole("group", { name: "CADENCE" });
  // The row carries facts only; the drawer says the Cadence (#158).
  await expect(cadence.locator("small")).toHaveText("Auto · daily");
  await expect(
    cadence.getByRole("button", { name: "Auto", exact: true }),
  ).toHaveClass(/active/);
  await cadence.getByRole("button", { name: "3h", exact: true }).click();
  await expect(
    cadence.getByRole("button", { name: "3h", exact: true }),
  ).toHaveClass(/active/);
  await expect(cadence.locator("small")).toHaveText("Every 3h");
  await cadence.getByRole("button", { name: "Auto", exact: true }).click();
  await expect(
    cadence.getByRole("button", { name: "Auto", exact: true }),
  ).toHaveClass(/active/);
  expect(state.patches).toEqual([
    { fetch_interval_h: 3 },
    { fetch_interval_h: null },
  ]);
  await page.screenshot({ path: "/tmp/sema-cadence-link-feed.png" });
});

// The Feed drawer and Add feed behave as Overlays (#157). Each step runs at
// the spec's widths, by key and by the pointer each width has: touch below
// the phone edge, a mouse from it.
const overlayWidths = [
  320,
  390,
  phoneViewportMaxWidth - 1,
  phoneViewportMaxWidth,
  compactHeaderMaxWidth - 1,
  compactHeaderMaxWidth,
  1280,
  1440,
];
type Input = "key" | "mouse" | "touch";
const pointerAt = (width: number): Input =>
  width < phoneViewportMaxWidth ? "touch" : "mouse";

/** Presses `control` the way `input` does: its key while it holds focus, a
 * click, or a tap. */
async function pressWith(input: Input, control: Locator, key = "Enter") {
  if (input === "key") {
    await control.focus();
    await control.page().keyboard.press(key);
  } else if (input === "mouse") await control.click();
  else await control.tap();
}

async function openDrawer(page: Page, input: Input, title: string) {
  const row = page.locator(".feed-manage-row").filter({ hasText: title });
  await pressWith(input, row);
  const drawer = page.getByRole("dialog", { name: title });
  await expect(drawer).toBeVisible();
  return { row, drawer };
}

for (const width of overlayWidths)
  for (const input of ["key", pointerAt(width)] as const)
    test.describe(() => {
      test.use({ hasTouch: input === "touch" });
      test(`a saved edit updates the Feed drawer in place, by ${input} at ${width}px`, async ({
        page,
      }) => {
        await page.setViewportSize({ width, height: 560 });
        const state = await openManager(page);
        const { drawer } = await openDrawer(page, input, "Journal 010");
        // Focus lands on the heading, so a phone raises no keyboard, and Tab
        // from it reaches Name first, before the Feed's Visit site.
        const heading = drawer.getByRole("heading", { name: "Journal 010" });
        await expect(heading).toBeFocused();
        await expect(
          drawer.getByRole("link", { name: "Visit site" }),
        ).toBeVisible();
        await page.keyboard.press("Tab");
        await expect(
          drawer.getByRole("textbox", { name: "NAME" }),
        ).toBeFocused();
        await heading.focus();
        await animationsFinished(page.locator(".feed-drawer-layer"), {
          subtree: true,
        });
        const hold = await animationTimeline(page);
        await hold(true);
        await drawer.evaluate((element) => {
          const cadence = element.querySelector<HTMLElement>(".interval-field");
          element.scrollTop = (cadence?.offsetTop ?? 0) - 16;
          (window as { semaDrawer?: Element }).semaDrawer = element;
        });
        const scrolled = () => drawer.evaluate((element) => element.scrollTop);
        await expect.poll(scrolled).toBeGreaterThan(0);
        const scrollTop = await scrolled();
        const sameDrawer = () =>
          drawer.evaluate(
            (element) =>
              (window as { semaDrawer?: Element }).semaDrawer === element,
          );
        const drawerMotion = () =>
          startedAnimations(page.locator(".feed-drawer-layer"), {
            // The Mute switch's knob is the control's own state, not the
            // drawer moving.
            except: [".mute-row > i"],
          });

        const threeHours = drawer
          .getByRole("group", { name: "CADENCE" })
          .getByRole("button", { name: "3h", exact: true });
        await pressWith(input, threeHours);
        await expect(threeHours).toHaveClass(/active/);
        await expect(threeHours).toBeFocused();
        await expect.poll(sameDrawer).toBe(true);
        await expect.poll(scrolled).toBe(scrollTop);
        await expect.poll(drawerMotion).toEqual([]);

        // Muting adds the status block above the switch, and the drawer's scroll keeps
        // the switch where it was on screen rather than its scrollTop.
        const mute = drawer.getByRole("checkbox", { name: /Mute feed/ });
        const muteRow = drawer.locator(".mute-row");
        const muteTop = () =>
          muteRow.evaluate((element) => element.getBoundingClientRect().top);
        // In full view first, so the press itself scrolls nothing.
        await muteRow.scrollIntoViewIfNeeded();
        const muteAt = await muteTop();
        if (input === "key") await pressWith(input, mute, "Space");
        else await pressWith(input, muteRow);
        await expect(drawer.locator(".feed-status-block")).toContainText(
          "Muted.",
        );
        await expect(mute).toBeChecked();
        await expect(mute).toBeFocused();
        await expect.poll(sameDrawer).toBe(true);
        await expect.poll(scrolled).toBeGreaterThanOrEqual(scrollTop);
        // Within the pixel the scroll rounds to.
        await expect
          .poll(async () => Math.abs((await muteTop()) - muteAt))
          .toBeLessThan(1);
        await expect.poll(drawerMotion).toEqual([]);
        expect(state.patches).toEqual([
          { fetch_interval_h: 3 },
          { muted: true },
        ]);
      });
    });

for (const width of [390, 1280])
  test(`Escape in the drawer's Name or Tag field undoes the typing before it closes, at ${width}px`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 800 });
    const state = await openManager(page);
    await openDrawer(page, "key", "Journal 010");
    const drawer = page.locator(".feed-drawer");
    const heading = drawer.getByRole("heading", { level: 2 });
    const name = drawer.getByRole("textbox", { name: "NAME" });
    await name.fill("Kept name");
    await page.keyboard.press("Tab");
    await expect(heading).toHaveText("Kept name");

    await name.fill("Half typed");
    await page.keyboard.press("Escape");
    await expect(name).toHaveValue("Kept name");
    await expect(heading).toBeFocused();
    await expect(drawer).toBeVisible();
    const tag = drawer.getByRole("textbox", { name: "Add tag" });
    await tag.fill("draft");
    await page.keyboard.press("Escape");
    await expect(tag).toHaveValue("");
    await expect(heading).toBeFocused();
    await expect(drawer).toBeVisible();
    // A later save lands after nothing the two Escapes could have sent.
    await drawer
      .getByRole("group", { name: "CADENCE" })
      .getByRole("button", { name: "3h", exact: true })
      .click();
    await expect.poll(() => state.patches.length).toBe(2);
    expect(state.patches).toEqual([
      { custom_title: "Kept name" },
      { fetch_interval_h: 3 },
    ]);

    await heading.focus();
    await page.keyboard.press("Escape");
    await expect(drawer).toHaveCount(0);
    await expect(
      page.locator(".feed-manage-row").filter({ hasText: "Kept name" }),
    ).toBeFocused();
    await expect(page.locator(".feeds-view")).toBeVisible();
  });

/** Presses the scrim beside or above the open Overlay, as `input` would. */
async function pressScrim(page: Page, input: Input) {
  if (input === "touch") await page.touchscreen.tap(10, 10);
  else await page.mouse.click(10, 10);
}

const focusCells = overlayWidths.flatMap((width) =>
  (["key", pointerAt(width)] as const).flatMap((input) =>
    (width === 390 || width === 1280
      ? (["dark", "light"] as const)
      : (["dark"] as const)
    ).map((theme) => ({ width, input, theme })),
  ),
);

for (const { width, input, theme } of focusCells)
  test.describe(() => {
    test.use({ hasTouch: pointerAt(width) === "touch" });
    const pointer = pointerAt(width);
    const cell = `by ${input} at ${width}px, ${theme}`;

    test(`the Feed drawer closes to the row that opened it, ${cell}`, async ({
      page,
    }) => {
      await page.setViewportSize({ width, height: 800 });
      await page.emulateMedia({ colorScheme: theme });
      await openManager(page);
      const drawer = page.locator(".feed-drawer");

      // Escape, or Close by the pointer, returns focus to the row.
      const { row } = await openDrawer(page, input, "Journal 010");
      if (input === "key") await page.keyboard.press("Escape");
      else
        await pressWith(
          input,
          drawer.getByRole("button", { name: "Close feed details" }),
        );
      await expect(drawer).toHaveCount(0);
      await expect(row).toBeFocused();

      // Back closes only the drawer, and Settings stays.
      await openDrawer(page, input, "Journal 010");
      await page.goBack();
      await expect(drawer).toHaveCount(0);
      await expect(row).toBeFocused();
      await expect(page.locator(".feeds-view")).toBeVisible();

      // So does a press on the scrim.
      await openDrawer(page, input, "Journal 010");
      await pressScrim(page, pointer);
      await expect(drawer).toHaveCount(0);
      await expect(page.locator(".feeds-view")).toBeVisible();

      // Cancelling a removal keeps focus on Remove feed.
      await openDrawer(page, input, "Journal 010");
      const removeFeed = drawer.getByRole("button", {
        name: "Remove feed",
        exact: true,
      });
      await pressWith(input, removeFeed);
      const cancel = drawer.getByRole("button", {
        name: "Cancel",
        exact: true,
      });
      if (input === "key") await page.keyboard.press("Escape");
      else await pressWith(input, cancel);
      await expect(removeFeed).toBeFocused();

      // Removing the Feed moves focus to the row after it.
      await pressWith(input, removeFeed);
      await pressWith(
        input,
        drawer.getByRole("button", { name: "Remove", exact: true }),
      );
      await expect(drawer).toHaveCount(0);
      await expect(page.locator(".feed-undo")).toContainText("Feed removed");
      await expect(
        page.locator(".feed-manage-row").filter({ hasText: "Journal 011" }),
      ).toBeFocused();
      await expect(
        page.locator(".feed-manage-row").filter({ hasText: "Journal 010" }),
      ).toHaveCount(0);
    });

    test(`Add feed closes to what opened it, ${cell}`, async ({ page }) => {
      await page.setViewportSize({ width, height: 800 });
      await page.emulateMedia({ colorScheme: theme });
      await openManager(page);
      const opener = page.locator(".feed-add");
      const dialog = page.getByRole("dialog", { name: "Add feed" });
      const open = async () => {
        await pressWith(input, opener);
        await expect(dialog).toBeVisible();
      };

      await open();
      if (input === "key") await page.keyboard.press("Escape");
      else
        await pressWith(
          input,
          dialog.getByRole("button", { name: "Close add feed" }),
        );
      await expect(dialog).toHaveCount(0);
      await expect(opener).toBeFocused();

      await open();
      await page.goBack();
      await expect(dialog).toHaveCount(0);
      await expect(opener).toBeFocused();
      await expect(page.locator(".feeds-view")).toBeVisible();

      await open();
      await pressScrim(page, pointer);
      await expect(dialog).toHaveCount(0);
      await expect(page.locator(".feeds-view")).toBeVisible();

      // A Feed added returns focus to Add feed too.
      await open();
      await dialog.getByPlaceholder("example.com").fill("new-journal.example");
      await page.keyboard.press("Enter");
      // A phone's primary reads "Add feed" whatever it adds (#163).
      await expect(dialog.locator(".candidate-card")).toContainText(
        "New Journal",
      );
      const add = dialog.locator("footer .primary");
      await expect(add).toBeEnabled();
      await pressWith(input, add);
      await expect(dialog).toHaveCount(0);
      await expect(opener).toBeFocused();
      await expect(
        page.locator(".feed-manage-row").filter({ hasText: "New Journal" }),
      ).toHaveCount(1);
    });
  });

for (const [width, input] of [
  [390, "touch"],
  [1280, "key"],
  [1280, "mouse"],
] as const)
  test.describe(() => {
    test.use({ hasTouch: input === "touch" });
    test(`Retry keeps focus while it retries, by ${input} at ${width}px`, async ({
      page,
    }) => {
      await page.setViewportSize({ width, height: 800 });
      const state = await openManager(page, { holdRetry: true });
      const { drawer } = await openDrawer(page, input, "Journal 003");
      const retry = drawer.getByRole("button", { name: /Retry now/ });
      await pressWith(input, retry);
      const retrying = drawer.getByRole("button", { name: /Retrying…/ });
      await expect(retrying).toHaveAttribute("aria-disabled", "true");
      await expect(retrying).toBeFocused();
      await expect.poll(() => state.retries).toEqual(["feed-3"]);
      state.releaseRetry();
      await expect(retry).toBeFocused();
      await expect(retry).not.toHaveAttribute("aria-disabled");
      await expect(page.locator(".link-toast")).toHaveText(
        "Feed queued for retry",
      );
    });
  });

// Motion follows the input behind each change (#157): a pointer or a finger
// enters the drawer and Add feed and fades them out, a key opens and closes
// them in place, and reduced motion moves nothing.
const overlays = [
  {
    name: "the Feed drawer",
    layer: ".feed-drawer-layer",
    panel: "feed-drawer",
    opener: (page: Page) =>
      page.locator(".feed-manage-row").filter({ hasText: "Journal 010" }),
    close: (page: Page) =>
      page.getByRole("button", { name: "Close feed details" }),
    desktop: "translateX(100%)",
  },
  {
    name: "Add feed",
    layer: ".add-feed-layer",
    panel: "add-feed-dialog",
    opener: (page: Page) => page.locator(".feed-add"),
    close: (page: Page) => page.getByRole("button", { name: "Close add feed" }),
    desktop: "translateY(12px)",
  },
];

for (const overlay of overlays)
  for (const width of overlayWidths)
    test.describe(() => {
      const pointer = pointerAt(width);
      test.use({ hasTouch: pointer === "touch" });
      test(`${overlay.name} moves for ${pointer} and stays put for a key at ${width}px`, async ({
        page,
      }) => {
        await page.setViewportSize({ width, height: 800 });
        await openManager(page);
        const layer = page.locator(overlay.layer);
        const opened = page.locator(`.${overlay.panel}`);
        const motion = (frames: string) =>
          startedAnimations(layer, { durations: true, frames });
        const hold = await animationTimeline(page);
        await hold(true);

        await pressWith(pointer, overlay.opener(page));
        await expect(opened).toBeVisible();
        await expect
          .poll(() => motion("transform"))
          .toEqual([
            `animate() on .${overlay.panel} for 180ms transform ${width < phoneViewportMaxWidth ? "translateY(100%)" : overlay.desktop} → none`,
            `animate() on ${overlay.layer} for 180ms transform undefined → undefined`,
          ]);
        await hold(false);
        await animationsFinished(layer, { subtree: true });
        await hold(true);
        await page.keyboard.press("Escape");
        // Held, a fade would keep it mounted.
        await expect(layer).toHaveCount(0);

        await pressWith("key", overlay.opener(page));
        await expect(opened).toBeVisible();
        await expect.poll(() => motion("transform")).toEqual([]);
        await pressWith(pointer, overlay.close(page));
        await expect
          .poll(() => motion("opacity"))
          .toEqual([`animate() on ${overlay.layer} for 140ms opacity 1 → 0`]);
        await hold(false);
        await expect(layer).toHaveCount(0);
      });
    });

for (const overlay of overlays)
  for (const width of [390, 1280])
    test.describe(() => {
      const pointer = pointerAt(width);
      test.use({ hasTouch: pointer === "touch" });
      test(`${overlay.name} moves nothing under reduced motion, by ${pointer} at ${width}px`, async ({
        page,
      }) => {
        await page.setViewportSize({ width, height: 800 });
        await page.emulateMedia({ reducedMotion: "reduce" });
        await openManager(page);
        const layer = page.locator(overlay.layer);
        const hold = await animationTimeline(page);
        await hold(true);
        await pressWith(pointer, overlay.opener(page));
        await expect(page.locator(`.${overlay.panel}`)).toBeVisible();
        // Reduced motion's 0.01ms rule (styles.css) turns Add feed's field
        // taking focus into transitions of its ring, which never move.
        await expect
          .poll(() =>
            startedAnimations(layer, { except: [".add-address input"] }),
          )
          .toEqual([]);
        await pressWith(pointer, overlay.close(page));
        await expect(layer).toHaveCount(0);
      });
    });

const title40 = "The Quarterly Review of Typographic Arts";
const title120 =
  "An Exceedingly Long Newsletter Title About Architecture, Urbanism, Landscape and the Slow History of Public Squares and Parks".slice(
    0,
    120,
  );
/** 500 Feeds, among them a 40-character title, a 120-character title and a
 * Feed with no title. */
const worstCaseFeeds = (): Feed[] => [
  ...fixtures.map((feed) =>
    feed.feed_id === "feed-11"
      ? { ...feed, title: title40 }
      : feed.feed_id === "feed-12"
        ? { ...feed, title: title120 }
        : feed.feed_id === "feed-13"
          ? { ...feed, title: undefined, url: "https://untitled.example/feed" }
          : feed,
  ),
  ...Array.from({ length: 180 }, (_, index) => ({
    ...fixtures[8],
    feed_id: `feed-${320 + index}`,
    title: `Journal ${320 + index}`,
    url: `https://journal-${320 + index}.example/feed`,
  })),
];

/** How many of `element`'s characters, spaces aside, are drawn inside its
 * own box, so not cut by an ellipsis or a clamp. */
const visibleCharacters = (element: Locator) =>
  element.evaluate((el) => {
    const box = el.getBoundingClientRect();
    const text = el.firstChild as Text;
    let shown = 0;
    for (let index = 0; index < text.data.length; index++) {
      if (/\s/.test(text.data[index])) continue;
      const range = document.createRange();
      range.setStart(text, index);
      range.setEnd(text, index + 1);
      const rect = range.getBoundingClientRect();
      if (
        rect.width > 0 &&
        rect.left >= box.left - 0.5 &&
        rect.right <= box.right + 0.5 &&
        rect.top >= box.top - 0.5 &&
        rect.bottom <= box.bottom + 0.5
      )
        shown++;
    }
    return shown;
  });

/** The distinct lines `element`'s text is drawn on. */
const textLines = (element: Locator) =>
  element.evaluate((el) => {
    const range = document.createRange();
    range.selectNodeContents(el);
    return new Set(
      [...range.getClientRects()]
        .filter((rect) => rect.width > 0)
        .map((rect) => Math.round(rect.top + rect.height / 2)),
    ).size;
  });

// Every width in both themes, a mouse from the phone edge and touch below
// it, over 500 Feeds with the worst titles (#158): the phone gives a title
// the full width and two lines, the header stays on one line, targets take
// 44px under touch, and the list holds no live region per row.
for (const width of overlayWidths)
  for (const theme of ["dark", "light"] as const)
    test.describe(() => {
      const phone = width < phoneViewportMaxWidth;
      test.use({ hasTouch: phone });
      test(`rows, header and targets fit 500 Feeds at ${width}px (${theme})`, async ({
        page,
      }) => {
        await page.setViewportSize({ width, height: 900 });
        await page.emulateMedia({ colorScheme: theme });
        await openManager(page, { feeds: worstCaseFeeds() });
        expect(title40).toHaveLength(40);
        expect(title120).toHaveLength(120);

        expect(
          await page.locator(".feeds-view [role='status']").count(),
        ).toBeLessThanOrEqual(2);
        await expect
          .poll(() =>
            page.evaluate(
              () => document.documentElement.scrollWidth <= innerWidth,
            ),
          )
          .toBe(true);

        const row = (title: string) =>
          page.locator(".feed-manage-row").filter({ hasText: title });
        const title = (name: string) => row(name).locator("strong");
        await expect
          .poll(() => visibleCharacters(title(title40)))
          .toBeGreaterThanOrEqual(24);
        await expect(title("untitled.example")).toHaveText(
          "untitled.example/feed",
        );
        for (const name of [title40, title120, "untitled.example"]) {
          const facts = row(name).locator(".feed-row-facts");
          await expect(facts).toBeVisible();
          // The facts line sits under the title on one line, inside the row.
          await expect.poll(() => textLines(facts)).toBe(1);
          await expect
            .poll(() =>
              row(name).evaluate((el) => {
                const box = el.getBoundingClientRect();
                const title = el.querySelector("strong");
                const facts = el.querySelector(".feed-row-facts");
                if (!title || !facts) return false;
                const t = title.getBoundingClientRect();
                const f = facts.getBoundingClientRect();
                return (
                  t.right <= box.right + 0.5 &&
                  f.right <= box.right + 0.5 &&
                  f.top >= t.bottom - 0.5
                );
              }),
            )
            .toBe(true);
        }
        if (phone) {
          // The title takes the row's width and up to two lines.
          await expect
            .poll(() =>
              title(title120).evaluate((el) =>
                Math.round(
                  el.getBoundingClientRect().height /
                    Number.parseFloat(getComputedStyle(el).lineHeight),
                ),
              ),
            )
            .toBe(2);
          await expect
            .poll(() => visibleCharacters(title(title40)))
            .toBe(title40.replaceAll(" ", "").length);
        }

        // The header: on a phone the crumb reads "/ settings", "? keys" is
        // hidden, and every control sits on the one line.
        const header = page.locator(".feeds-header");
        const crumb = header.locator(".feeds-crumb");
        await expect(crumb).toHaveText(
          phone ? "/ settings" : "/ feeds & settings",
        );
        await expect(
          header.getByRole("button", { name: "? keys" }),
        ).toBeVisible({ visible: !phone });
        const signOut = header.getByRole("button", { name: "sign out" });
        await expect.poll(() => textLines(signOut)).toBe(1);
        await expect.poll(() => textLines(crumb)).toBe(1);
        await expect
          .poll(() =>
            header.evaluate((el) => {
              const shown = [...el.children].filter(
                (child) => child.getClientRects().length > 0,
              );
              const middles = shown.map((child) => {
                const rect = child.getBoundingClientRect();
                return rect.top + rect.height / 2;
              });
              return Math.max(...middles) - Math.min(...middles);
            }),
          )
          .toBeLessThanOrEqual(2);

        if (!phone) return;
        // Under touch each of these takes a 44px target.
        const height = (locator: Locator) =>
          locator.evaluate((el) => el.getBoundingClientRect().height);
        const targets = {
          "need attention": page
            .locator(".feed-manager-title")
            .getByRole("button", { name: /need attention/ }),
          "View keyboard shortcuts": page.getByRole("button", {
            name: "View keyboard shortcuts",
          }),
        };
        for (const [name, target] of Object.entries(targets))
          expect(await height(target), name).toBeGreaterThanOrEqual(44);
        const { drawer } = await openDrawer(page, "touch", "Journal 010");
        // Measured once the sheet has risen, not mid-transform.
        await animationsFinished(page.locator(".feed-drawer-layer"), {
          subtree: true,
        });
        expect(
          await height(drawer.getByRole("link", { name: "Visit site" })),
          "Visit site",
        ).toBeGreaterThanOrEqual(44);
      });
    });

const tag40 = "typography-and-the-long-history-of-print";
/** The fixtures with Journal 010 carrying 15 Tags, one of them 40
 * characters, and a 120-character title. */
const fifteenTagFeeds = (): Feed[] =>
  fixtures.map((feed) =>
    feed.feed_id === "feed-10"
      ? {
          ...feed,
          title: title120,
          tags: [
            ...Array.from({ length: 14 }, (_, index) => `tag-${index + 10}`),
            tag40,
          ].sort(),
        }
      : feed,
  );
const mono = /^"?IBM Plex Mono/;

// The ticket's cells (#164): a phone under touch and a desktop under a
// mouse, in both themes, over a Feed with 15 Tags, a 40-character Tag and a
// 120-character title.
for (const width of [320, 390, 1280])
  for (const theme of ["dark", "light"] as const)
    test.describe(() => {
      const input = pointerAt(width);
      test.use({ hasTouch: input === "touch" });
      test(`the drawer fits a 15-Tag Feed, refuses an 11th Tag and sets bookkeeping in mono, at ${width}px (${theme})`, async ({
        page,
      }) => {
        expect(tag40).toHaveLength(40);
        await page.setViewportSize({ width, height: 800 });
        await page.emulateMedia({ colorScheme: theme });
        const state = await openManager(page, { feeds: fifteenTagFeeds() });

        // The summary shows once, under a sans H1, in mono.
        const title = page.locator(".feed-manager-title");
        await expect(title.locator("p")).toHaveText(
          "320 feeds · 5 need attention",
        );
        await expect(title.locator("p")).toHaveCSS("font-family", mono);
        await expect(title.locator("h1")).toHaveCSS(
          "font-family",
          /^"?Instrument Sans/,
        );
        await expect(page.locator(".feeds-header .feeds-crumb")).toBeVisible();
        await expect(page.locator(".feeds-header")).not.toContainText(
          "need attention",
        );

        const { drawer } = await openDrawer(page, input, title120);
        await animationsFinished(page.locator(".feed-drawer-layer"), {
          subtree: true,
        });
        // The title wraps in full, and nothing in the header runs past it.
        const heading = drawer.getByRole("heading", { level: 2 });
        await expect
          .poll(() => visibleCharacters(heading))
          .toBe(title120.replaceAll(" ", "").length);
        await expect.poll(() => textLines(heading)).toBeGreaterThan(1);
        for (const box of [drawer.locator(":scope > header"), drawer])
          await expect
            .poll(() => box.evaluate((el) => el.scrollWidth <= el.clientWidth))
            .toBe(true);

        // Every chip, the 40-character one included, keeps its × inside
        // the editor.
        const editor = drawer.locator(".tag-editor");
        await expect(editor.locator(".tag-chip")).toHaveCount(15);
        await expect
          .poll(() =>
            editor.evaluate((el) => {
              const box = el.getBoundingClientRect();
              return [...el.querySelectorAll(".tag-chip")].map((chip) => {
                const x = chip.querySelector("button svg");
                if (!x) return "no ×";
                const rect = x.getBoundingClientRect();
                const chipRect = chip.getBoundingClientRect();
                return rect.width > 0 &&
                  rect.left >= box.left &&
                  rect.right <= box.right &&
                  rect.top >= box.top &&
                  rect.bottom <= box.bottom &&
                  chipRect.right <= box.right
                  ? "inside"
                  : `${chip.textContent} out`;
              });
            }),
          )
          .toEqual(Array(15).fill("inside"));

        // Bookkeeping in the drawer is mono.
        for (const hint of await drawer.locator(".content-row small").all())
          await expect(hint).toHaveCSS("font-family", mono);
        await expect(drawer.locator(".interval-field small")).toHaveCSS(
          "font-family",
          mono,
        );

        // An 11th Tag keeps its draft and says why, in Alarm.
        const add = drawer.getByRole("textbox", { name: "Add tag" });
        await add.fill("fresh");
        await add.press("Enter");
        const refusal = drawer.getByText("A Feed carries up to 10 Tags.");
        await expect(refusal).toBeVisible();
        await expect(refusal).toHaveCSS("color", alarm[theme]);
        await expect(add).toHaveValue("fresh");
        await expect(add).toHaveAttribute("aria-invalid", "true");
        await expect(add).toHaveAccessibleDescription(
          "A Feed carries up to 10 Tags.",
        );
        expect(state.patches).toEqual([]);

        // The long Tag's × is in reach.
        await pressWith(
          input,
          drawer.getByRole("button", { name: `Remove ${tag40} tag` }),
        );
        await expect.poll(() => state.patches.length).toBe(1);
        expect(state.patches[0].tags).toHaveLength(14);
        expect(state.patches[0].tags).not.toContain(tag40);
      });
    });

for (const width of [320, 1280])
  test.describe(() => {
    const input = pointerAt(width);
    test.use({ hasTouch: input === "touch" });
    test(`a failed save restores the stored Name and switch, at ${width}px`, async ({
      page,
    }) => {
      await page.setViewportSize({ width, height: 800 });
      const state = await openManager(page, {
        failPatches: 2,
        feeds: fixtures.map((feed) =>
          feed.feed_id === "feed-10"
            ? { ...feed, custom_title: "Stored Name" }
            : feed,
        ),
      });
      await openDrawer(page, input, "Stored Name");
      // The dialog's name follows the Name, so find it by its class.
      const drawer = page.locator(".feed-drawer");
      const row = page.locator(".feed-manage-row[data-feed-id='feed-10']");
      const name = drawer.getByRole("textbox", { name: "NAME" });
      await expect(name).toHaveValue("Stored Name");
      await name.fill("Unsaved Name");
      await name.press("Tab");
      await expect(page.locator(".link-toast")).toHaveText(
        "Couldn’t update feed",
      );
      expect(state.patches).toEqual([{ custom_title: "Unsaved Name" }]);
      await expect(name).toHaveValue("Stored Name");
      await expect(drawer.getByRole("heading", { level: 2 })).toHaveText(
        "Stored Name",
      );
      await expect(row.locator("strong")).toHaveText("Stored Name");

      // A switch whose save fails turns back.
      const mute = drawer.getByRole("checkbox", { name: /Mute feed/ });
      await pressWith(input, drawer.locator(".mute-row"));
      await expect.poll(() => state.patches.length).toBe(2);
      await expect(mute).not.toBeChecked();

      // The next save goes through.
      await name.fill("Saved Name");
      await name.press("Tab");
      await expect(row.locator("strong")).toHaveText("Saved Name");
      await expect(name).toHaveValue("Saved Name");
    });
  });

test("a Tag over 32 characters keeps its draft and says why", async ({
  page,
}) => {
  const state = await openManager(page);
  const { drawer } = await openDrawer(page, "mouse", "Journal 010");
  const add = drawer.getByRole("textbox", { name: "Add tag" });
  await add.fill("x".repeat(33));
  await add.press("Enter");
  const refusal = drawer.getByText("Keep a Tag to 32 characters.");
  await expect(refusal).toBeVisible();
  await expect(add).toHaveValue("x".repeat(33));
  expect(state.patches).toEqual([]);
  // Editing clears the message, and a Tag within the limit saves.
  await add.press("Backspace");
  await expect(refusal).toHaveCount(0);
  await add.press("Enter");
  await expect
    .poll(() => state.patches)
    .toEqual([{ tags: ["technology", "topic-2", "x".repeat(32)] }]);
});

for (const width of [320, 1280])
  test(`counts stay blank while the Feeds load, at ${width}px`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 800 });
    const state = await openManager(page, { holdFeeds: true });
    await expect(page.locator(".feed-empty")).toHaveText("Loading feeds…");
    await expect.poll(() => state.heldFeeds.length).toBeGreaterThan(0);
    const title = page.locator(".feed-manager-title");
    const filters = page.locator(".feed-filters");
    for (const region of [page.locator(".feeds-header"), title, filters])
      await expect(region).not.toHaveText(/\d/);
    state.releaseFeeds();
    await expect(title.locator("p")).toHaveText("320 feeds · 5 need attention");
    await expect(
      filters.getByRole("button", { name: "All", exact: false }).first(),
    ).toHaveText("All 320");
  });

test("Settings speaks GLOSSARY's words", async ({ page }) => {
  const state = await openManager(page, { failRecompute: true });
  const operations = page.locator(".feed-operations");
  await operations.locator("summary").click();
  await expect(operations).toContainText(
    "340 Signals · Behaviour on 12,840 Items in the last 90 days",
  );
  await operations.getByRole("button", { name: "Recompute ranking" }).click();
  await expect.poll(() => state.recomputes).toBe(1);
  await expect(page.locator(".link-toast")).toHaveText("Couldn’t recompute");

  const { drawer } = await openDrawer(page, "mouse", "Journal 010");
  const mute = drawer.locator(".mute-row");
  await expect(mute.locator("small")).toHaveText(
    "Stop fetching. Its live Items leave every view until you unmute it.",
  );
  await expect(mute.locator("svg.lucide-bell-off")).toHaveCount(1);
  await drawer.getByRole("button", { name: "Remove feed" }).click();
  await expect(drawer.locator(".remove-confirm p")).toHaveText(
    "Its live Items vanish now. Kept Items stay in the Archive.",
  );
});

// An edit made while another saves waits its turn rather than being dropped
// (#156): a Cadence pressed while Name saves, a Name typed while a switch
// saves.
test("an edit made while another saves is kept and saved after it", async ({
  page,
}) => {
  const state = await openManager(page, { holdPatches: true });
  await openDrawer(page, "mouse", "Journal 010");
  // Named by its title, the drawer is renamed as Name saves.
  const drawer = page.locator(".feed-drawer");
  const name = drawer.getByRole("textbox", { name: "NAME" });
  await name.fill("Kept name");
  await drawer.getByRole("button", { name: "3h", exact: true }).click();
  await expect
    .poll(() => state.patches)
    .toEqual([{ custom_title: "Kept name" }]);
  state.releasePatches();
  await expect
    .poll(() => state.patches)
    .toEqual([{ custom_title: "Kept name" }, { fetch_interval_h: 3 }]);
  state.releasePatches();
  await expect(
    drawer.getByRole("button", { name: "3h", exact: true }),
  ).toHaveAttribute("aria-pressed", "true");
  await expect(name).toHaveValue("Kept name");

  const always = drawer.getByRole("checkbox", {
    name: /Always generate summaries/,
  });
  await always.click();
  await expect.poll(() => state.patches).toHaveLength(3);
  await name.fill("Second name");
  await name.blur();
  await expect(name).toHaveValue("Second name");
  state.releasePatches();
  await expect
    .poll(() => state.patches.slice(2))
    .toEqual([{ always_generate: true }, { custom_title: "Second name" }]);
  state.releasePatches();
  await expect(always).toBeChecked();
  await expect(name).toHaveValue("Second name");
  await expect(
    page.locator(".feed-manage-row").filter({ hasText: "Second name" }),
  ).toHaveCount(1);
});

// A queued Feed is ok: its row shows its age and its drawer no status block,
// except "Queued for a fetch" once Retry in that drawer queued it. Retry
// moving into that block keeps focus, and unmuting moves nothing (#156).
for (const [width, input] of [
  [390, "touch"],
  [1280, "key"],
  [1280, "mouse"],
] as const)
  test.describe(() => {
    test.use({ hasTouch: input === "touch" });
    test(`Retry on a healthy Feed keeps focus as it moves into the block, by ${input} at ${width}px`, async ({
      page,
    }) => {
      await page.setViewportSize({ width, height: 800 });
      const state = await openManager(page);
      const { drawer } = await openDrawer(page, input, "Journal 010");
      const block = drawer.locator(".feed-status-block");
      await expect(block).toHaveCount(0);
      await pressWith(input, drawer.getByRole("button", { name: "Retry now" }));
      await expect.poll(() => state.retries).toEqual(["feed-10"]);
      await expect(block).toContainText("Queued for a fetch");
      await expect(
        block.getByRole("button", { name: "Retry now" }),
      ).toBeFocused();
      await expect(drawer.locator(".drawer-actions")).toHaveCount(1);

      const row = page.locator(".feed-manage-row[data-feed-id='feed-10']");
      await expect(row.locator(".feed-row-facts")).not.toContainText("queued");
      await page.keyboard.press("Escape");
      await expect(drawer).toBeHidden();
      await openDrawer(page, input, "Journal 010");
      await expect(block).toHaveCount(0);
    });

    test(`unmuting a Feed adds no block and moves nothing, by ${input} at ${width}px`, async ({
      page,
    }) => {
      await page.setViewportSize({ width, height: 800 });
      const state = await openManager(page);
      const { drawer } = await openDrawer(page, input, "Journal 004");
      const mute = drawer.getByRole("checkbox", { name: /Mute feed/ });
      const muteRow = drawer.locator(".mute-row");
      await muteRow.scrollIntoViewIfNeeded();
      if (input === "key") await pressWith(input, mute, "Space");
      else await pressWith(input, muteRow);
      await expect.poll(() => state.patches).toEqual([{ muted: false }]);
      await expect(mute).not.toBeChecked();
      await expect(mute).toBeFocused();
      await expect(drawer.locator(".feed-status-block")).toHaveCount(0);
      const end = drawer.locator(":scope > .drawer-actions");
      await expect(
        end.getByRole("button", { name: "Retry now" }),
      ).toBeVisible();
      await expect(
        end.getByRole("button", { name: "Remove feed" }),
      ).toBeVisible();
    });
  });

// A click that leaves focus on the page, as Safari's does, still returns
// focus to Add feed's button when the dialog closes (#156).
test("Add feed opened without focusing its button returns focus to it", async ({
  page,
}) => {
  await openManager(page);
  await page.evaluate(() =>
    (document.activeElement as HTMLElement | null)?.blur(),
  );
  const add = page.locator(".feed-add");
  await add.dispatchEvent("click");
  const dialog = page.getByRole("dialog", { name: "Add feed" });
  await expect(dialog).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await expect(add).toBeFocused();
});

// A Feed restored by Undo keeps its ID; closing its drawer later returns
// focus to its own row, not to the neighbour that took focus when it was
// removed (#156).
test("closing a restored Feed's drawer focuses its own row", async ({
  page,
}) => {
  await openManager(page);
  const { drawer } = await openDrawer(page, "key", "Journal 010");
  await drawer.getByRole("button", { name: "Remove feed" }).click();
  await drawer.getByRole("button", { name: "Remove", exact: true }).click();
  await expect(drawer).toBeHidden();
  await expect(
    page.locator(".feed-manage-row[data-feed-id='feed-11']"),
  ).toBeFocused();
  await page.getByRole("button", { name: "Undo", exact: true }).click();
  const row = page.locator(".feed-manage-row[data-feed-id='feed-10']");
  await expect(row).toHaveCount(1);
  await openDrawer(page, "key", "Journal 010");
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toBeHidden();
  await expect(row).toBeFocused();
});

// Escape pressed while a closing Overlay fades out is the Overlay's, so it
// never closes Settings behind it (#156).
for (const overlay of overlays)
  test(`Escape during ${overlay.name}'s fade leaves Settings open`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await openManager(page);
    const layer = page.locator(overlay.layer);
    await overlay.opener(page).click();
    await expect(page.locator(`.${overlay.panel}`)).toBeVisible();
    await animationsFinished(layer, { subtree: true });
    const hold = await animationTimeline(page);
    await hold(true);
    await overlay.close(page).click();
    await expect
      .poll(() => startedAnimations(layer, { durations: true }))
      .toEqual([`animate() on ${overlay.layer} for 140ms`]);
    await page.keyboard.press("Escape");
    await hold(false);
    await expect(layer).toHaveCount(0);
    await expect(page.locator(".feeds-view")).toBeVisible();
  });

// A removal that fails says so and keeps the drawer on its confirm, and a
// second press while one is in flight removes nothing more (#156).
test("the drawer's Remove says when it fails and runs once", async ({
  page,
}) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  const state = await openManager(page, { failDelete: true });
  const { drawer } = await openDrawer(page, "mouse", "Architecture Notes");
  await drawer.getByRole("button", { name: "Remove feed" }).click();
  const confirm = drawer.getByRole("button", { name: "Remove", exact: true });
  await confirm.click();
  await expect(page.locator(".link-toast")).toHaveText("Couldn’t remove feed");
  await expect(drawer).toBeVisible();
  await expect(confirm).toBeVisible();
  expect(state.deletes).toEqual(["feed-1"]);
  expect(errors).toEqual([]);
  await page.keyboard.press("Escape");
  await page.keyboard.press("Escape");
  await expect(drawer).toBeHidden();

  const { drawer: other } = await openDrawer(page, "mouse", "Journal 010");
  await other.getByRole("button", { name: "Remove feed" }).click();
  await other.getByRole("button", { name: "Remove", exact: true }).dblclick();
  await expect(page.locator(".feed-undo")).toContainText("Feed removed");
  expect(state.deletes).toEqual(["feed-1", "feed-10"]);
});

// A refetch that fails after a removal says so, and the grid still learns
// the Feeds changed (#156).
test("a failed refetch after removing a Feed says so and still updates the grid", async ({
  page,
}) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  const state = await openManager(page, { failFeedsAfterDelete: true });
  const { drawer } = await openDrawer(page, "mouse", "Journal 010");
  await drawer.getByRole("button", { name: "Remove feed" }).click();
  await drawer.getByRole("button", { name: "Remove", exact: true }).click();
  await expect(drawer).toBeHidden();
  await expect(page.locator(".link-toast")).toHaveText(
    "Couldn’t refresh feeds after removing",
  );
  // Settings' refetch, then the grid's own.
  await expect.poll(() => state.feedsAfterDelete).toBe(2);
  await expect(page.locator(".feed-manage-row")).toHaveCount(319);
  expect(errors).toEqual([]);
});

// A Tag added while the one before it still saves builds on it, so neither
// is lost (#156).
test("two Tags added in quick succession are both saved", async ({ page }) => {
  const state = await openManager(page, { holdPatches: true });
  const { drawer } = await openDrawer(page, "mouse", "Journal 010");
  const add = drawer.getByRole("textbox", { name: "Add tag" });
  await add.fill("alpha");
  await add.press("Enter");
  await add.fill("beta");
  await add.press("Enter");
  await expect(drawer.locator(".tag-chip")).toHaveText([
    "alpha",
    "beta",
    "technology",
    "topic-2",
  ]);
  await expect.poll(() => state.patches).toHaveLength(1);
  state.releasePatches();
  await expect.poll(() => state.patches).toHaveLength(2);
  state.releasePatches();
  expect(state.patches).toEqual([
    { tags: ["alpha", "technology", "topic-2"] },
    { tags: ["alpha", "beta", "technology", "topic-2"] },
  ]);
  await expect(drawer.locator(".tag-chip")).toHaveText([
    "alpha",
    "beta",
    "technology",
    "topic-2",
  ]);
});

// A save that went through, followed by a refetch that failed, says the
// list is stale, not that the update failed; the switch keeps its state.
test("a failed refetch after a save doesn't call the save failed", async ({
  page,
}) => {
  await openManager(page, { failFeedsAfterPatch: true });
  const { drawer } = await openDrawer(page, "mouse", "Journal 010");
  await drawer.locator(".mute-row").click();
  await expect(page.locator(".link-toast")).toHaveText(
    "Couldn’t refresh feeds after updating",
  );
  await expect(
    drawer.getByRole("checkbox", { name: /Mute feed/ }),
  ).toBeChecked();
});

// With nothing needing attention, the summary's count is text, not a button
// that empties the list behind a filter no chip shows.
test("the summary filters only when a Feed needs attention", async ({
  page,
}) => {
  const healthy = fixtures.slice(10, 11).map((feed) => ({
    ...feed,
    status: "ok" as const,
    error_count: 0,
    muted: false,
  }));
  await openManager(page, { feeds: healthy });
  const summary = page.locator(".feed-manager-title p");
  await expect(summary).toHaveText("1 feed · 0 need attention");
  await expect(summary.getByRole("button")).toHaveCount(0);
});
