import { INITIAL_POLL_INTERVAL } from "../src/item-session";
import { compactHeaderMaxWidth, phoneViewportMaxWidth } from "../src/viewport";
import { animationsFinished, animationTimeline } from "./animations";
import { openReader, touchReader } from "./reader";
import { activateStandalone, simulateStatusBar } from "./standalone";
import { expect, type Page, test } from "./test";

const makeItem = (id: string, fetched: string, read = false) => ({
  item_id: id,
  feed_id: "daily",
  feed_title: "Daily",
  url: `https://example.com/${id}`,
  title: id,
  summary: `Summary of ${id}`,
  summary_source: "feed",
  published_ts: "2026-09-01T12:00:00Z",
  fetched_ts: fetched,
  has_body: false,
  extract_quality: 0.8,
  score: 0.5,
  size: "M",
  read,
  signal: 0,
  hearted: false,
});

async function openGrid(page: Page, empty = false, tag = false) {
  await page.clock.install({ time: new Date("2026-09-08T02:00:00Z") });
  await page.addInitScript(() => localStorage.setItem("sema.signed-in", "1"));
  const requests: URL[] = [];
  const items = [
    makeItem("Today unread", "2026-09-07T07:00:00Z"),
    makeItem("Today read", "2026-09-08T01:00:00Z", true),
    makeItem("Yesterday read", "2026-09-07T06:59:59Z", true),
    makeItem("Older unread", "2026-09-05T12:00:00Z"),
  ];
  await page.route("**/api/**", async (route) => {
    const url = new URL(route.request().url());
    if (!url.pathname.startsWith("/api/")) {
      await route.continue();
      return;
    }
    if (route.request().method() !== "GET") {
      await route.fulfill({ status: 204 });
    } else if (url.pathname === "/api/me") {
      await route.fulfill({
        json: {
          profile: {
            email: "reader@example.com",
            created_at: "2026-09-01T00:00:00Z",
            order_pref: "chrono",
            tag_pref: tag ? "design" : "",
            heart_count: 0,
          },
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
    } else if (url.pathname === "/api/feeds") {
      await route.fulfill({
        json: {
          feeds: [
            {
              feed_id: "daily",
              title: "Daily",
              url: "https://example.com/feed",
              tags: ["design"],
            },
            {
              feed_id: "other",
              title: "Other",
              url: "https://example.org/feed",
              tags: ["design"],
            },
          ],
        },
      });
    } else if (url.pathname === "/api/feeds/counts") {
      requests.push(url);
      const today = url.searchParams.has("fetched_from");
      await route.fulfill({
        json: {
          feeds: empty
            ? {}
            : {
                daily: { all: today ? 10 : 1200, unread: 24 },
                other: { all: today ? 8 : 4, unread: 6 },
              },
        },
      });
    } else if (
      url.pathname === "/api/items" ||
      url.pathname === "/api/stories"
    ) {
      requests.push(url);
      const from = url.searchParams.get("fetched_from");
      const before = url.searchParams.get("fetched_before");
      const selected = (empty ? [] : items).filter(
        (item) =>
          (!item.read || url.searchParams.get("include_read") === "true") &&
          (!from || Date.parse(item.fetched_ts) >= Date.parse(from)) &&
          (!before || Date.parse(item.fetched_ts) < Date.parse(before)),
      );
      await route.fulfill({
        json:
          url.pathname === "/api/stories"
            ? { stories: [] }
            : { items: selected, next_cursor: null },
      });
    } else {
      await route.fulfill({ json: {} });
    }
  });
  await page.goto("/");
  // Feeds with nothing live, unscoped, show the Live Window state (#94).
  await expect(
    page.locator(empty && !tag ? ".grid-state" : ".grid-scroll"),
  ).toBeVisible();
  return requests;
}

test.use({ timezoneId: "America/Vancouver" });
test("Escape closes related items before clearing the tag filter", async ({
  page,
}) => {
  await openGrid(page, false, true);
  const title = page.locator(".scope-cell__title");
  await expect(title).toHaveText("#design");
  await page.locator('[data-item-id="Today unread"]').hover();
  await page.keyboard.press("r");
  const panel = page.getByRole("dialog", { name: "Similar to Today unread" });
  await expect(panel).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(panel).toBeHidden();
  await expect(title).toHaveText("#design");
  await page.keyboard.press("Escape");
  await expect(title).toHaveText("All");
});

for (const width of [1440, 393]) {
  test(`scope counts and geometry at ${width}`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    const requests = await openGrid(page);
    const cell = page.locator(
      width < compactHeaderMaxWidth ? ".header-filter-summary" : ".scope-cell",
    );
    const count = page.locator(
      width < compactHeaderMaxWidth
        ? ".filter-button .scope-count"
        : ".scope-cell__count",
    );
    await expect(cell).toHaveText(
      width < compactHeaderMaxWidth
        ? "Latest30"
        : "All30 unread items · 2 feeds",
    );
    // Polled: the grid lays out under the heading from a ResizeObserver, so a
    // single read can land before it does (SEMA_E2E_STRESS=resize in CI).
    const heading =
      width < compactHeaderMaxWidth ? page.locator(".tag-strip") : cell;
    await expect
      .poll(async () => {
        const [top, first] = await Promise.all([
          heading.boundingBox(),
          page.locator('[data-item-id="Today unread"]').boundingBox(),
        ]);
        if (!first || !top) return "missing the heading or the first card";
        const gap = Math.round(first.y - (top.y + top.height));
        return gap >= 0 ? "below the heading" : `${-gap}px over the heading`;
      })
      .toBe("below the heading");
    await page.keyboard.press("m");
    await expect(count).toHaveText("29");
    await page.keyboard.press("a");
    await page.keyboard.press("g");
    await page.keyboard.press("t");
    await expect(cell).toHaveText(
      width < compactHeaderMaxWidth
        ? "Latest · Today · With read18"
        : "Today18 items · 2 feeds",
    );
    const request = requests.findLast(
      (url) => url.pathname === "/api/feeds/counts",
    );
    expect(request?.searchParams.get("fetched_from")).toBe(
      "2026-09-07T07:00:00.000Z",
    );
    expect(request?.searchParams.get("fetched_before")).toBe(
      "2026-09-08T07:00:00.000Z",
    );
    await page.keyboard.press("#");
    await page.getByRole("option", { name: /^design/ }).click();
    if (width < compactHeaderMaxWidth) {
      await expect(page.locator(".active-tag-chip .tag-chip-name")).toHaveText(
        "design",
      );
      await expect(cell).toHaveText("Latest · Today · With read18");
    } else await expect(cell).toHaveText("#design18 items today · 2 feeds");
    await page.keyboard.press("Escape");
    await page.keyboard.press("#");
    await page.getByRole("option", { name: /^Daily/ }).click();
    const scopeTitle = page.locator(
      width < compactHeaderMaxWidth
        ? ".active-tag-chip .tag-chip-name"
        : ".scope-cell__title",
    );
    await expect(scopeTitle).toHaveText("Daily");
    if (width < compactHeaderMaxWidth) {
      await expect(count).toHaveText("10");
      await page.locator(".filter-button").click();
      const sheet = page.getByRole("dialog", { name: "Filter", exact: true });
      await expect(
        sheet.getByRole("radio", { name: "Front Page", exact: true }),
      ).toBeDisabled();
      await expect(sheet.locator(".scope-order-lock")).toHaveText(
        "Latest only while scoped to a Feed. Show all feeds to use the Front Page.",
      );
      await page.getByRole("button", { name: "Close filter" }).click();
      await expect(
        page.locator(".active-tag-chip .source-badge"),
      ).toBeVisible();
    } else {
      await expect(cell.locator(".scope-cell__meta")).toHaveText(
        "10 items today",
      );
      await expect(cell.locator(".source-badge")).toBeVisible();
    }
    await page.keyboard.press("g");
    await page.keyboard.press("r");
    await expect(cell).toHaveCount(0);
    await expect(page.locator(".tag-strip")).toHaveCount(0);
  });
  test(`empty scopes at ${width}`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await openGrid(page, true);
    await expect(page.locator(".scope-cell")).toHaveCount(0);
    await expect(
      page.getByRole("heading", { name: "Nothing in the Live Window" }),
    ).toBeVisible();
    await page.keyboard.press("g");
    await page.keyboard.press("t");
    if (width >= compactHeaderMaxWidth)
      await expect(page.locator(".scope-cell")).toHaveText(
        "Today0 unread items",
      );
    else
      await expect(page.locator(".filter-button")).toHaveAccessibleName(
        /Today, Unread only/,
      );
    await expect(
      page.getByRole("heading", { name: "Nothing unread today" }),
    ).toBeVisible();
    if (width < phoneViewportMaxWidth) {
      await page.getByRole("button", { name: "Show all", exact: true }).click();
      await expect(page.locator(".filter-button")).toHaveAccessibleName(
        /Window: All, Unread only/,
      );
    }
    await page.keyboard.press("#");
    await page.getByRole("option", { name: /^design/ }).click();
    await expect(
      page.getByRole("heading", { name: "End of #design" }),
    ).toBeVisible();
    if (width < phoneViewportMaxWidth)
      await page
        .locator(".end-of-feed")
        .getByRole("button", { name: "Show all feeds", exact: true })
        .click();
    else await page.keyboard.press("Escape");
    if (width < compactHeaderMaxWidth)
      await expect(page.locator(".active-tag-chip")).toHaveCount(0);
    else
      await expect(page.locator(".scope-cell__title")).not.toHaveText(
        "#design",
      );
  });
}
for (const width of [1280, 768, 390])
  for (const theme of ["dark", "light"] as const) {
    test(`tag screenshot ${width} ${theme}`, async ({ page }) => {
      await page.setViewportSize({ width, height: 900 });
      await page.emulateMedia({ colorScheme: theme });
      await openGrid(page, false, true);
      await page.keyboard.press("g");
      await page.keyboard.press("a");
      await page.keyboard.press("a");
      await expect(
        page.locator(
          width < compactHeaderMaxWidth
            ? ".filter-button .scope-count"
            : ".scope-cell__count",
        ),
      ).toHaveText("1,204");
      const meta = page.locator(
        width < compactHeaderMaxWidth
          ? ".filter-button .scope-count"
          : ".scope-cell__meta",
      );
      await expect
        .poll(() => meta.evaluate((el) => el.scrollHeight))
        .toBeLessThan(25);
      await page.screenshot({
        path: `/tmp/sema-scope-cell-${width}-${theme}.png`,
      });
    });
  }

test("arrival pill aligns with the scope title", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.emulateMedia({ colorScheme: "light" });
  await openGrid(page);
  await page.route("**/api/items?*", (route) =>
    route.fulfill({
      json: {
        items: [makeItem("New arrival", "2026-09-08T02:01:00Z")],
        next_cursor: null,
      },
    }),
  );
  await page.clock.fastForward(INITIAL_POLL_INTERVAL);
  const pill = page.getByRole("button", { name: "1 new", exact: true });
  await expect(pill).toBeVisible();
  await expect
    .poll(async () => {
      const [pillRect, titleRect] = await Promise.all([
        pill.boundingBox(),
        page.locator(".scope-cell__title").boundingBox(),
      ]);
      if (!pillRect || !titleRect) return "missing the pill or the title";
      return Math.abs(
        pillRect.y + pillRect.height / 2 - titleRect.y - titleRect.height / 2,
      );
    })
    .toBeLessThanOrEqual(2);
  await page.screenshot({ path: "/tmp/sema-scope-pill-1280-light.png" });
});

for (const grouped of [false, true]) {
  test(`opening ${grouped ? "a story" : "articles"} then clearing leaves no stale unread count`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 1000 });
    await openGrid(page);
    const initial = Array.from({ length: 4 }, (_, i) =>
      makeItem(`read-sequence-${i}`, "2026-09-07T12:00:00Z"),
    );
    const incoming = makeItem("pending-arrival", "2026-09-08T02:01:00Z");
    const read = new Set<string>();
    let arrivals = false;
    await page.route("**/api/**", async (route) => {
      const request = route.request();
      const url = new URL(request.url());
      if (request.method() !== "GET") {
        if (url.pathname === "/api/items/read-batch") {
          const body = request.postDataJSON();
          for (const id of body.ids)
            body.read === false ? read.delete(id) : read.add(id);
        } else if (url.pathname.endsWith("/read")) {
          const id = decodeURIComponent(url.pathname.split("/")[3]);
          request.postDataJSON().read === false
            ? read.delete(id)
            : read.add(id);
        }
        return route.fulfill({ status: 204 });
      }
      if (url.pathname === "/api/feeds/counts")
        return route.fulfill({
          json: {
            feeds: {
              daily: {
                all: 4 + Number(arrivals),
                unread: 4 - read.size + Number(arrivals),
              },
            },
          },
        });
      if (url.pathname === "/api/items")
        return route.fulfill({
          json: {
            items: [
              ...(arrivals ? [incoming] : []),
              ...(grouped ? initial.slice(2) : initial),
            ].map((item) => ({ ...item, read: read.has(item.item_id) })),
            next_cursor: null,
          },
        });
      if (url.pathname === "/api/stories")
        return route.fulfill({
          json: {
            stories: grouped
              ? [
                  {
                    story_id: "read-sequence",
                    source_count: 2,
                    order_key: 0.9,
                    size: "L",
                    items: initial.slice(0, 2).map((item) => ({
                      ...item,
                      story_id: "read-sequence",
                      read: read.has(item.item_id),
                    })),
                  },
                ]
              : [],
          },
        });
      if (url.pathname.startsWith("/api/items/")) {
        const item = initial.find(
          (item) =>
            item.item_id === decodeURIComponent(url.pathname.split("/")[3]),
        );
        if (item)
          return route.fulfill({
            json: { ...item, read: read.has(item.item_id) },
          });
      }
      return route.fallback();
    });
    await page.reload();
    if (grouped)
      await page
        .getByRole("radio", { name: "Front Page", exact: true })
        .click();
    const count = page.locator(".scope-cell__count");
    await expect(count).toHaveText("4");
    if (grouped) {
      await page.locator('[data-story-id="read-sequence"] .story-lead').click();
      await expect(openReader(page)).toBeVisible();
      await page.keyboard.press("Escape");
    } else {
      for (const item of initial.slice(0, 2)) {
        await page
          .locator(`[data-item-id="${item.item_id}"] .cell-main`)
          .click();
        // The previous reader is still leaving when this click lands, so wait
        // for an open one that shows this Item (#69).
        await expect(
          openReader(page).getByRole("heading", {
            name: item.title,
            exact: true,
          }),
        ).toBeVisible();
        await page.keyboard.press("Escape");
      }
    }
    await expect(count).toHaveText("2");
    arrivals = true;
    await page.clock.fastForward(INITIAL_POLL_INTERVAL);
    await expect(
      page.getByRole("button", { name: "1 new", exact: true }),
    ).toBeVisible();
    await page
      .getByRole("button", { name: "Mark the rest read & clear", exact: true })
      .click();
    await expect(page.locator(".grid-cell, .story-card")).toHaveCount(0);
    // The Scope cell stays at 0, holding the pill's row (#112).
    await expect(count).toHaveText("0");
    await expect(
      page.getByRole("heading", { name: "You're all caught up" }),
    ).toBeVisible();
    await page.getByRole("button", { name: "1 new", exact: true }).click();
    await expect(
      page.locator('[data-item-id="pending-arrival"]'),
    ).toBeVisible();
    await expect(count).toHaveText("1");
  });
}

for (const [width, height, theme] of [
  [1440, 900, "light"],
  [1440, 900, "dark"],
  [390, 844, "light"],
] as const) {
  test(`closed section ${width} ${theme}`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    await page.emulateMedia({ colorScheme: theme });
    await openGrid(page, true);
    await page.keyboard.press("#");
    await page.getByRole("option", { name: /^design/ }).click();
    const section = page.locator(".end-of-feed.empty-grid");
    await expect(section.getByRole("heading")).toHaveText("End of #design");
    await expect(section.getByRole("button").first()).toHaveText(
      width < phoneViewportMaxWidth ? "Show all feedsEsc" : "Show read itemsA",
    );
    if (width >= compactHeaderMaxWidth)
      await expect(page.locator(".scope-cell__count")).toHaveAttribute(
        "data-zero",
        "true",
      );
    else
      await expect(page.locator(".filter-button .scope-count")).toHaveText("0");
    const heading = page.locator(
      width < compactHeaderMaxWidth ? ".tag-strip-spacer" : ".scope-cell",
    );
    await expect
      .poll(async () => {
        const [cell, rect, copy] = await Promise.all([
          heading.boundingBox(),
          section.boundingBox(),
          section.locator(":scope > div").boundingBox(),
        ]);
        if (!cell || !rect || !copy) return "missing";
        return { gap: rect.y - cell.y - cell.height, inset: copy.x };
      })
      .toEqual({
        gap: width < compactHeaderMaxWidth ? 16 : 26,
        inset: width < phoneViewportMaxWidth ? 12 : 16,
      });
    await expect
      .poll(() =>
        section.evaluate((el) => getComputedStyle(el, "::before").content),
      )
      .toBe("none");
    await page.screenshot({
      path: `/tmp/sema-closed-section-${width}-${theme}.png`,
      animations: "disabled",
    });
  });
}

test("phone tag strip hops scopes in one tap and the sheet owns order", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await openGrid(page);
  await page.route("**/api/feeds", (route) =>
    route.fulfill({
      json: {
        feeds: [
          {
            feed_id: "daily",
            title: "Daily",
            url: "https://example.com/feed",
            tags: ["design"],
          },
          {
            feed_id: "other",
            title: "Other",
            url: "https://example.org/feed",
            tags: ["news"],
          },
          {
            feed_id: "quiet",
            title: "Quiet",
            url: "https://example.net/feed",
            tags: ["quiet"],
          },
        ],
      },
    }),
  );
  await page.reload();
  const chips = page.locator(
    ".tag-strip__chip:not(.tag-strip__chip--hash):not(.tag-strip__chip--feeds)",
  );
  // Ranked by count; the zero-count tag stays out of the strip.
  await expect(chips).toHaveText(["design24", "news6"]);
  await chips.nth(1).click();
  await expect(page.locator(".active-tag-chip .tag-chip-name")).toHaveText(
    "news",
  );
  await expect(chips).toHaveText(["design24"]);
  await expect(page.locator(".header-filter-summary")).toHaveText("Latest6");
  await page.locator(".active-tag-chip .tag-chip-close").click();
  await expect(page.locator(".active-tag-chip")).toHaveCount(0);
  await expect(chips).toHaveText(["design24", "news6"]);
  await page
    .getByRole("button", { name: "Scope to a feed", exact: true })
    .click();
  await expect(page.getByRole("option")).toHaveText([
    /Daily/,
    /Other/,
    /Quiet/,
  ]);
  await page.keyboard.press("Escape");
  await page
    .getByRole("button", { name: "Scope to a tag or feed", exact: true })
    .click();
  await expect(page.getByRole("option", { name: /^quiet/ })).toBeVisible();
  await page.keyboard.press("Escape");
  await page.locator(".filter-button").click();
  const sheet = page.getByRole("dialog", { name: "Filter", exact: true });
  await sheet.getByRole("radio", { name: "Front Page", exact: true }).click();
  // An order choice closes the sheet, as a Window choice does (#110).
  await expect(sheet).toHaveCount(0);
  await page.locator(".filter-button").click();
  await expect(
    sheet.getByRole("radio", { name: "Front Page", exact: true }),
  ).toBeChecked();
  await page.getByRole("button", { name: "Close filter" }).click();
  await expect(page.locator(".header-filter-summary")).toHaveText("30");
});

// Enter on a focused header control is the control's, not the grid's: the grid
// opens the Cursor's reader on Enter, and once took it from every header
// control, Tag strip chip and Scope chip, which then never acted.
for (const width of [compactHeaderMaxWidth, compactHeaderMaxWidth - 1]) {
  test(`Enter on a focused header control acts on it, not on the Cursor, at ${width}px`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 900 });
    await openGrid(page);
    const noReader = () => expect(page.locator(".reader")).toHaveCount(0);
    const press = async (control: ReturnType<Page["locator"]>) => {
      await control.focus();
      await page.keyboard.press("Enter");
    };
    if (width >= compactHeaderMaxWidth) {
      const today = page.getByRole("radio", { name: "Today", exact: true });
      await press(today);
      await expect(today).toBeChecked();
      await noReader();
      const unread = page.getByRole("switch", { name: "Unread", exact: true });
      await press(unread);
      await expect(unread).not.toBeChecked();
      await noReader();
      await press(
        page.getByRole("button", {
          name: "Scope to a tag or feed",
          exact: true,
        }),
      );
      await expect(page.getByRole("combobox")).toBeFocused();
      await noReader();
      await page.keyboard.press("Escape");
    } else {
      await press(page.locator(".header-filter-summary"));
      const sheet = page.getByRole("dialog", { name: "Filter", exact: true });
      await expect(sheet).toBeVisible();
      await noReader();
      await page.keyboard.press("Escape");
      await expect(sheet).toHaveCount(0);
      await press(page.locator(".tag-strip__chip", { hasText: "design" }));
      await expect(page.locator(".active-tag-chip .tag-chip-name")).toHaveText(
        "design",
      );
      await noReader();
      await press(page.locator(".active-tag-chip .tag-chip-body"));
      await expect(page.getByRole("combobox")).toBeFocused();
      await noReader();
      await page.keyboard.press("Escape");
    }
    const archive = page.getByRole("button", { name: "Archive", exact: true });
    await press(archive);
    await expect(archive).toHaveAttribute("aria-pressed", "true");
    await noReader();
  });
}

test("scoped header fits at 360 with the longest summary", async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 780 });
  await openGrid(page, false, true);
  await page.keyboard.press("g");
  await page.keyboard.press("y");
  const summary = page.locator(".header-filter-summary");
  await expect(summary).toContainText("Latest · Yesterday");
  // The sheet's switch, since `a` waits out the Window's reload.
  await summary.click();
  await page.getByRole("switch", { name: "Unread only" }).click();
  await page.getByRole("button", { name: "Close filter" }).click();
  await expect(summary).toContainText("Latest · Yesterday · With read");
  await expect
    .poll(async () => {
      const [chip, menu, search] = await Promise.all([
        page.locator(".active-tag-chip").boundingBox(),
        page.getByRole("button", { name: "More" }).boundingBox(),
        page.getByRole("button", { name: "Search", exact: true }).boundingBox(),
      ]);
      // A zero-size box would pass the bounds (#57).
      if (!chip?.width || !menu?.width || !search?.width)
        return "missing a header control";
      return {
        chipFits: chip.width >= 84,
        menuInside: menu.x + menu.width <= 360,
        searchAfterChip: search.x >= chip.x + chip.width,
      };
    })
    .toEqual({ chipFits: true, menuInside: true, searchAfterChip: true });
  await expect(page.locator(".active-tag-chip .tag-chip-close")).toBeVisible();
  await expect
    .poll(() => page.evaluate(() => document.documentElement.scrollWidth))
    .toBeLessThanOrEqual(360);
});

test("the Archive keeps a scope trigger on phones", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await openGrid(page);
  const trigger = page.getByRole("button", {
    name: "Scope to a tag or feed",
    exact: true,
  });
  // Live grid: the strip's hash chip is the one trigger.
  await expect(trigger).toHaveCount(1);
  await expect(page.locator(".tag-strip")).toBeVisible();
  await page.keyboard.press("g");
  await page.keyboard.press("r");
  await expect(page.locator(".tag-strip")).toHaveCount(0);
  await expect(page.locator(".app-header .tag-trigger")).toBeVisible();
  await page.locator(".app-header .tag-trigger").click();
  await expect(page.getByRole("option", { name: /^design/ })).toBeVisible();
  await page.keyboard.press("Escape");
});

test("same-window counts stay numeric while a new window shows counting", async ({
  page,
}) => {
  await openGrid(page);
  const count = page.locator(".scope-cell__count");
  await expect(count).toHaveText("30");
  let started!: () => void;
  const refreshing = new Promise<void>((resolve) => {
    started = resolve;
  });
  // openGrid supplied the first response; every subsequent counts response waits.
  await page.route("**/api/feeds/counts*", async (route) => {
    const today = new URL(route.request().url()).searchParams.has(
      "fetched_from",
    );
    started();
    await new Promise((resolve) => setTimeout(resolve, 400));
    await route.fulfill({
      json: {
        feeds: {
          daily: { all: today ? 10 : 1200, unread: today ? 9 : 23 },
          other: { all: today ? 8 : 6, unread: 6 },
        },
      },
    });
  });
  await page.locator('[data-item-id="Today unread"]').hover();
  await page.keyboard.press("m");
  await expect(count).toHaveText("29");
  // Opening the tag picker flushes the read batch and refreshes the same window.
  await page.keyboard.press("#");
  await refreshing;
  const samples: (string | null)[] = [];
  for (let elapsed = 0; elapsed <= 400; elapsed += 50) {
    // Read synchronously: locator.textContent() would wait through a missing count.
    samples.push(
      await page.evaluate(
        () => document.querySelector(".scope-cell__count")?.textContent ?? null,
      ),
    );
    if (elapsed < 400) await new Promise((resolve) => setTimeout(resolve, 50));
  }
  expect(samples).toHaveLength(9);
  for (const sample of samples) expect(sample ?? "").toMatch(/^\d[\d,]*$/);
  await expect(count).toHaveText("29");
  await page.keyboard.press("Escape");
  const changedWindow = page.waitForRequest((request) => {
    const url = new URL(request.url());
    return (
      url.pathname === "/api/feeds/counts" &&
      url.searchParams.has("fetched_from")
    );
  });
  await page.keyboard.press("g");
  await page.keyboard.press("t");
  await changedWindow;
  await expect(page.locator(".scope-cell__meta")).toContainText("counting");
  await expect(count).toHaveCount(0);
  await expect(count).toHaveText("15");
});

test("the phone filter summary shows no count until it is known", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await openGrid(page, false, true);
  const summary = page.locator(".filter-button");
  await expect(summary.locator(".scope-count")).toHaveText("30");
  let release = () => {};
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route("**/api/feeds/counts?*", async (route) => {
    await held;
    await route.fulfill({
      json: {
        feeds: { daily: { all: 10, unread: 3 }, other: { all: 8, unread: 2 } },
      },
    });
  });
  const changedWindow = page.waitForRequest((request) =>
    new URL(request.url()).searchParams.has("fetched_from"),
  );
  await page.keyboard.press("g");
  await page.keyboard.press("t");
  await changedWindow;
  await expect(summary.locator(".scope-count")).toHaveCount(0);
  await expect(summary).not.toContainText("–");
  await expect(summary).toHaveAttribute("aria-label", /counting$/);
  release();
  await expect(summary.locator(".scope-count")).toHaveText("5");
});

test("filter sheet fetches missing windows in parallel and caches until refresh", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await openGrid(page, false, true);
  await expect(page.locator(".filter-button .scope-count")).toHaveText("30");
  const requests: string[] = [];
  const releases: Array<() => void> = [];
  await page.route("**/api/feeds/counts?*", async (route) => {
    requests.push(route.request().url());
    await new Promise<void>((resolve) => releases.push(resolve));
    await route.fulfill({
      json: {
        feeds: { daily: { all: 10, unread: 3 }, other: { all: 8, unread: 2 } },
      },
    });
  });
  await page.locator(".filter-button").click();
  const sheet = page.getByRole("dialog", { name: "Filter", exact: true });
  await expect.poll(() => requests.length).toBe(2);
  await expect(sheet.locator(".filter-date .scope-count")).toHaveText([
    "",
    "",
    "30",
  ]);
  for (const release of releases) release();
  await expect(sheet.locator(".filter-date .scope-count")).toHaveText([
    "5",
    "5",
    "30",
  ]);
  await page.getByRole("button", { name: "Close filter" }).click();
  await page.locator(".filter-button").click();
  await expect(sheet.locator(".filter-date .scope-count")).toHaveText([
    "5",
    "5",
    "30",
  ]);
  expect(requests).toHaveLength(2);
  await sheet.getByRole("switch", { name: "Unread only" }).uncheck();
  await expect.poll(() => requests.length).toBe(4);
  for (const release of releases) release();
  await expect(sheet.locator(".filter-date .scope-count")).toHaveText([
    "18",
    "18",
    "1,204",
  ]);
  await page.keyboard.press("Escape");
});

for (const width of [390, 768, 1280])
  for (const theme of ["dark", "light"] as const)
    test(`Drop 25 capture ${width} ${theme}`, async ({ page }) => {
      await page.setViewportSize({ width, height: 900 });
      await page.emulateMedia({ colorScheme: theme });
      await openGrid(page);
      await expect(
        page.locator(
          width < compactHeaderMaxWidth
            ? ".filter-button .scope-count"
            : ".scope-cell__count",
        ),
      ).toHaveText("30");
      await page.screenshot({
        path: `/tmp/sema-drop25-${width}-${theme}.png`,
        animations: "disabled",
      });
      if (width < compactHeaderMaxWidth) {
        await page.locator(".filter-button").click();
        await expect(
          page.getByRole("dialog", { name: "Filter", exact: true }),
        ).toBeVisible();
        await page.screenshot({
          path: `/tmp/sema-drop25-${width}-${theme}-sheet.png`,
          animations: "disabled",
        });
      }
    });

test("phone Tag chips drop as soon as their Items are read", async ({
  page,
}) => {
  await page.setViewportSize({ width: 393, height: 852 });
  await page.clock.install({ time: new Date("2026-09-08T02:00:00Z") });
  await page.addInitScript(() => localStorage.setItem("sema.signed-in", "1"));
  const feeds = [
    { feed_id: "apple-feed", tags: ["apple", "technology"] },
    { feed_id: "art-feed", tags: ["art"] },
  ];
  const items = feeds.map((feed) => ({
    ...makeItem(feed.feed_id.replace("-feed", ""), "2026-09-07T12:00:00Z"),
    feed_id: feed.feed_id,
  }));
  const read = new Set<string>();
  await page.route("**/api/**", async (route) => {
    const url = new URL(route.request().url());
    if (!url.pathname.startsWith("/api/")) {
      await route.continue();
      return;
    }
    if (route.request().method() !== "GET") {
      if (url.pathname === "/api/items/read-batch")
        for (const id of route.request().postDataJSON().ids) read.add(id);
      await route.fulfill({ status: 204 });
    } else if (url.pathname === "/api/me") {
      await route.fulfill({
        json: {
          profile: {
            email: "reader@example.com",
            created_at: "2026-09-01T00:00:00Z",
            order_pref: "chrono",
            tag_pref: "",
            heart_count: 0,
          },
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
    } else if (url.pathname === "/api/feeds") {
      await route.fulfill({
        json: {
          feeds: feeds.map((feed) => ({
            ...feed,
            title: feed.feed_id,
            url: `https://example.com/${feed.feed_id}`,
          })),
        },
      });
    } else if (url.pathname === "/api/feeds/counts") {
      await route.fulfill({
        json: {
          feeds: Object.fromEntries(
            items.map((item) => [
              item.feed_id,
              { all: 1, unread: read.has(item.item_id) ? 0 : 1 },
            ]),
          ),
        },
      });
    } else if (url.pathname === "/api/items") {
      await route.fulfill({
        json: {
          items: items.filter(
            (item) =>
              !read.has(item.item_id) ||
              url.searchParams.get("include_read") === "true",
          ),
          next_cursor: null,
        },
      });
    } else if (url.pathname === "/api/stories") {
      await route.fulfill({ json: { stories: [] } });
    } else {
      await route.fulfill({ json: {} });
    }
  });
  await page.goto("/");
  const chips = page.locator(
    ".tag-strip__chip:not(.tag-strip__chip--hash, .tag-strip__chip--feeds)",
  );
  await expect(chips).toHaveText(["apple1", "art1", "technology1"]);
  await page
    .getByRole("button", { name: "Mark the rest read & clear", exact: true })
    .click();
  await expect(
    page.getByRole("heading", { name: "You're all caught up" }),
  ).toBeVisible();
  await expect(chips).toHaveCount(0);
});

// A touch close keeps the reader mounted for its 220ms exit, and the grid
// takes clicks once the reader has slid past a cell, before that exit ends.
// Pausing the clock holds the exit's timer while the slide runs on real time,
// so the click lands inside that window every run rather than one in a hundred
// (#69). A key or a mouse closes it without the slide, so a tap closes it.
test.describe("on a touch screen", () => {
  test.use({ hasTouch: true });

  test("opening an Item while the reader leaves shows it", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 1000 });
    await openGrid(page);
    const reader = page.locator(".reader");
    await page.locator('[data-item-id="Today unread"] .cell-main').tap();
    await expect(openReader(page)).toHaveCSS("animation-name", "reader-in");
    // Short of the first poll, so no reload lands mid-test.
    await page.clock.pauseAt(new Date("2026-09-08T02:01:00Z"));
    await reader.locator(".reader-back").tap();
    await expect(reader).toHaveClass(/closing/);
    await expect(reader).toHaveCSS("transition-duration", "0.22s");
    await animationsFinished(reader);
    await page.locator('[data-item-id="Older unread"] .cell-main').tap();
    await page.clock.runFor(1000);
    await expect(reader).not.toHaveClass(/closing/);
    await expect(
      reader.getByRole("heading", { name: "Older unread" }),
    ).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(reader).toHaveClass(/closing/);
    await page.clock.runFor(1000);
    await expect(reader).toHaveCount(0);
  });
});

// Opening and closing the reader by a key or a mouse comes in and leaves in
// place, with the grid under it still (input-modality.ts); touch keeps the
// slide (above). The held timeline would keep a slide that ran at its start,
// short of where the reader sits, for as long as each poll runs.
test("the reader opens and closes in place by key and mouse", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 1000 });
  await openGrid(page);
  const reader = page.locator(".reader");
  const readerX = () => reader.evaluate((el) => el.getBoundingClientRect().x);
  const hold = await animationTimeline(page);
  await hold(true);
  // Short of the first poll, so no reload lands mid-test. The paused clock
  // holds each closing reader mounted.
  await page.clock.pauseAt(new Date("2026-09-08T02:01:00Z"));

  await page.keyboard.press("ArrowRight");
  await page.keyboard.press("Enter");
  await expect(openReader(page)).toBeVisible();
  await expect.poll(readerX).toBe(0);
  await page.keyboard.press("Escape");
  await expect(reader).toHaveClass(/closing/);
  await expect.poll(readerX).toBe(1440);
  await expect(page.locator(".grid-scroll")).toHaveCSS(
    "transition-duration",
    "0s",
  );
  await page.clock.runFor(1000);
  await expect(reader).toHaveCount(0);

  await page.locator('[data-item-id="Today unread"] .cell-main').click();
  await expect(openReader(page)).toBeVisible();
  await expect.poll(readerX).toBe(0);
  await reader.locator(".reader-back").click();
  await expect(reader).toHaveClass(/closing/);
  await expect.poll(readerX).toBe(1440);
  await page.clock.runFor(1000);
  await expect(reader).toHaveCount(0);
});

// A reader that came in place still follows a swipe-back from its first move:
// starting the swipe must not restart the slide-in it skipped, which the held
// timeline would keep at the right edge.
test("a swipe on a reader opened in place follows the finger", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 1000 });
  await openGrid(page);
  const reader = page.locator(".reader");
  const hold = await animationTimeline(page);
  await hold(true);
  await page.keyboard.press("ArrowRight");
  await page.keyboard.press("Enter");
  await expect(openReader(page)).toBeVisible();
  await touchReader(page, "touchstart", 300);
  await touchReader(page, "touchmove", 420);
  await expect(reader).toHaveClass(/swiping/);
  await expect
    .poll(() => reader.evaluate((el) => el.getBoundingClientRect().x))
    .toBeLessThan(720);
  await expect(reader).toHaveCSS("animation-name", "none");
});

// Real touch input through CDP, with the clock held so a drag's pace is the
// test's, not the runner's.
async function realTouch(page: Page) {
  await page.clock.pauseAt(new Date("2026-09-08T02:00:30Z"));
  const session = await page.context().newCDPSession(page);
  return (type: "touchStart" | "touchMove" | "touchEnd", y = 0, x = 0) =>
    session.send("Input.dispatchTouchEvent", {
      type,
      touchPoints: type === "touchEnd" ? [] : [{ x, y }],
    });
}

// The filter sheet drags by its grabber and header, which take every touch
// gesture, while its rows keep vertical panning so they scroll (#110). Under
// `pan-y` on the whole sheet, Chromium cancelled the drag after two moves.
// Real touch input (CDP) honours `touch-action`, as synthetic events don't.
test.describe("the filter sheet drag", () => {
  test.use({ hasTouch: true });

  async function openSheet(page: Page, height = 844) {
    await page.setViewportSize({ width: 390, height });
    await openGrid(page);
    await page.locator(".filter-button").tap();
    const sheet = page.getByRole("dialog", { name: "Filter", exact: true });
    await expect(sheet).toBeVisible();
    await animationsFinished(sheet);
    const touch = await realTouch(page);
    const top = () => sheet.evaluate((el) => el.getBoundingClientRect().top);
    return { sheet, touch, top, start: await top() };
  }

  const handles = {
    grabber: ".sheet-handle",
    header: "header strong",
  } as const;

  for (const [name, selector] of Object.entries(handles))
    test(`a drag from its ${name} follows the finger and dismisses past the threshold`, async ({
      page,
    }) => {
      const { sheet, touch, top, start } = await openSheet(page);
      const box = await sheet.locator(selector).boundingBox();
      if (!box) throw new Error(`Missing ${name} bounds`);
      const x = box.x + box.width / 2;
      const y = box.y + box.height / 2;
      const height = await sheet.evaluate((el) => el.clientHeight);
      await touch("touchStart", y, x);
      for (const step of [20, 60, 120, Math.ceil(height * 0.4)]) {
        await touch("touchMove", y + step, x);
        await expect.poll(top).toBeCloseTo(start + step, 0);
      }
      // Slow enough that only the distance can dismiss it.
      await page.clock.runFor(2000);
      await touch("touchEnd");
      await page.clock.runFor(1000);
      await expect(sheet).toHaveCount(0);
    });

  test("a short drag snaps the sheet back", async ({ page }) => {
    const { sheet, touch, top, start } = await openSheet(page);
    const box = await sheet.locator(handles.header).boundingBox();
    if (!box) throw new Error("Missing header bounds");
    const x = box.x + box.width / 2;
    const y = box.y + box.height / 2;
    await touch("touchStart", y, x);
    await touch("touchMove", y + 20, x);
    await touch("touchMove", y + 50, x);
    await expect.poll(top).toBeCloseTo(start + 50, 0);
    // Slow enough that the release isn't a fling.
    await page.clock.runFor(2000);
    await touch("touchEnd");
    await page.clock.runFor(1000);
    await expect(sheet).toBeVisible();
    await expect.poll(top).toBeCloseTo(start, 0);
  });

  test("a vertical swipe on the rows scrolls them and leaves the sheet", async ({
    page,
  }) => {
    // Short enough that the rows overflow the sheet's 80vh.
    const { sheet, touch, top, start } = await openSheet(page, 480);
    await expect
      .poll(() => sheet.evaluate((el) => el.scrollHeight - el.clientHeight))
      .toBeGreaterThan(40);
    const row = sheet.getByRole("radio", { name: "Latest", exact: true });
    const box = await row.boundingBox();
    if (!box) throw new Error("Missing row bounds");
    const x = box.x + box.width / 2;
    const y = box.y + box.height / 2;
    // Down first: at the top of the rows, a drag on them still isn't the sheet's.
    await touch("touchStart", y, x);
    for (const step of [10, 30, 60, 90]) {
      await touch("touchMove", y + step, x);
      await expect.poll(top).toBeCloseTo(start, 0);
    }
    await page.clock.runFor(2000);
    await touch("touchEnd");
    await page.clock.runFor(1000);
    await expect(sheet).toBeVisible();
    await expect.poll(top).toBeCloseTo(start, 0);
    await touch("touchStart", y, x);
    for (const step of [10, 30, 60, 90]) await touch("touchMove", y - step, x);
    await touch("touchEnd");
    await expect
      .poll(() => sheet.evaluate((el) => el.scrollTop))
      .toBeGreaterThan(0);
    await expect(sheet).toBeVisible();
    await expect.poll(top).toBeCloseTo(start, 0);
  });

  test("an order choice closes the sheet and Unread keeps it open", async ({
    page,
  }) => {
    const { sheet } = await openSheet(page);
    await sheet.getByRole("switch", { name: "Unread only" }).tap();
    await expect(sheet).toBeVisible();
    await expect(
      sheet.getByRole("switch", { name: "Unread only" }),
    ).not.toBeChecked();
    await sheet.getByRole("radio", { name: "Front Page", exact: true }).tap();
    await expect(sheet).toHaveCount(0);
    await page.locator(".filter-button").tap();
    await expect(
      sheet.getByRole("radio", { name: "Front Page", exact: true }),
    ).toBeChecked();
  });
});

// The phone More menu is an action sheet like the filter sheet: a grabber, a
// drag down to dismiss, the home-indicator inset, focus moved in and kept
// there, and no key hints on a touch-only surface (#111).
test.describe("the More sheet", () => {
  test.use({ hasTouch: true });

  async function openMore(page: Page) {
    await page.setViewportSize({ width: 390, height: 844 });
    await openGrid(page);
    await page.getByRole("button", { name: "More", exact: true }).tap();
    const sheet = page.getByRole("dialog", { name: "More options" });
    await expect(sheet).toBeVisible();
    await animationsFinished(sheet);
    return sheet;
  }

  test("it is an action sheet with a grabber and no key hints", async ({
    page,
  }) => {
    const sheet = await openMore(page);
    await expect(sheet.locator(".sheet-handle")).toBeVisible();
    await expect(sheet).toHaveCSS("border-top-left-radius", "14px");
    await expect(sheet).toHaveCSS("border-top-right-radius", "14px");
    await expect(sheet.locator("kbd")).toHaveCount(0);
  });

  test("it owns focus while open and gives it back to More", async ({
    page,
  }) => {
    const more = page.getByRole("button", { name: "More", exact: true });
    const focusInSheet = () =>
      page.evaluate(
        () =>
          document
            .querySelector('[role="dialog"][aria-label="More options"]')
            ?.contains(document.activeElement) ?? false,
      );
    let sheet = await openMore(page);
    await expect.poll(focusInSheet).toBe(true);
    const stops = await sheet.locator("button").count();
    for (let step = 0; step <= stops; step++) {
      await page.keyboard.press("Tab");
      await expect.poll(focusInSheet).toBe(true);
    }
    for (let step = 0; step <= stops; step++) {
      await page.keyboard.press("Shift+Tab");
      await expect.poll(focusInSheet).toBe(true);
    }
    await page.keyboard.press("Escape");
    await expect(sheet).toHaveCount(0);
    await expect(more).toBeFocused();

    await more.tap();
    sheet = page.getByRole("dialog", { name: "More options" });
    await expect.poll(focusInSheet).toBe(true);
    // A tap on the scrim above the sheet closes it.
    await page.touchscreen.tap(195, 40);
    await expect(sheet).toHaveCount(0);
    await expect(more).toBeFocused();
  });

  test("its last row clears the home indicator when installed", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await openGrid(page);
    await simulateStatusBar(page, 47, 34);
    await activateStandalone(page);
    await page.getByRole("button", { name: "More", exact: true }).tap();
    const sheet = page.getByRole("dialog", { name: "More options" });
    await animationsFinished(sheet);
    const last = sheet.locator(":scope > button").last();
    await expect(last).toContainText("Feeds & settings");
    await expect
      .poll(() =>
        last.evaluate(
          (row) => window.innerHeight - row.getBoundingClientRect().bottom,
        ),
      )
      .toBeGreaterThanOrEqual(34);
  });

  const handles = {
    grabber: ".sheet-handle",
    header: "header strong",
  } as const;

  for (const [name, selector] of Object.entries(handles))
    test(`a drag from its ${name} follows the finger and dismisses past the threshold`, async ({
      page,
    }) => {
      const sheet = await openMore(page);
      const touch = await realTouch(page);
      const top = () => sheet.evaluate((el) => el.getBoundingClientRect().top);
      const start = await top();
      const box = await sheet.locator(selector).boundingBox();
      if (!box) throw new Error(`Missing ${name} bounds`);
      const x = box.x + box.width / 2;
      const y = box.y + box.height / 2;
      const height = await sheet.evaluate((el) => el.clientHeight);
      await touch("touchStart", y, x);
      for (const step of [20, 40, Math.ceil(height * 0.4)]) {
        await touch("touchMove", y + step, x);
        await expect.poll(top).toBeCloseTo(start + step, 0);
      }
      // Slow enough that only the distance can dismiss it.
      await page.clock.runFor(2000);
      await touch("touchEnd");
      await page.clock.runFor(1000);
      await expect(sheet).toHaveCount(0);
      await expect(
        page.getByRole("button", { name: "More", exact: true }),
      ).toBeFocused();
    });

  test("a short drag snaps it back", async ({ page }) => {
    const sheet = await openMore(page);
    const touch = await realTouch(page);
    const top = () => sheet.evaluate((el) => el.getBoundingClientRect().top);
    const start = await top();
    const box = await sheet.locator(handles.header).boundingBox();
    if (!box) throw new Error("Missing header bounds");
    const x = box.x + box.width / 2;
    const y = box.y + box.height / 2;
    await touch("touchStart", y, x);
    await touch("touchMove", y + 10, x);
    await touch("touchMove", y + 20, x);
    await expect.poll(top).toBeCloseTo(start + 20, 0);
    await page.clock.runFor(2000);
    await touch("touchEnd");
    await page.clock.runFor(1000);
    await expect(sheet).toBeVisible();
    await expect.poll(top).toBeCloseTo(start, 0);
  });

  test("its theme row reads and looks like the header theme toggle", async ({
    page,
  }) => {
    const sheet = await openMore(page);
    const row = sheet.getByRole("button", { name: /^Theme: / });
    const toggle = page.locator(".app-header .theme-toggle");
    // The glyph's drawing, apart from the size it is drawn at.
    const glyph = (button: typeof row) =>
      button.evaluate((el) =>
        Array.from(el.querySelectorAll("svg > *"), (shape) =>
          shape.outerHTML.replace(/\s+/g, " "),
        ).join(""),
      );
    const seen = new Set<string>();
    for (let step = 0; step < 3; step++) {
      const label = await toggle.getAttribute("aria-label");
      if (!label) throw new Error("Missing theme toggle label");
      seen.add(label);
      await expect(row).toHaveAttribute("aria-label", label);
      await expect.poll(() => glyph(row)).toBe(await glyph(toggle));
      await row.tap();
      await expect(toggle).not.toHaveAttribute("aria-label", label);
    }
    expect([...seen]).toEqual([
      "Theme: system — switch to light",
      "Theme: light — switch to dark",
      "Theme: dark — switch to system",
    ]);
  });
});

// The header speaks the glossary (#101): Chrono order is labelled Latest, the
// Window is called Window, and a Scope control never says Filter; only the
// phone's Filter summary and sheet keep that name.
test.describe("header vocabulary", () => {
  // Copy the glossary retired, anywhere in the page's text or labels.
  const retiredCopy = (page: Page) =>
    page.evaluate(() => {
      const retired = /Chrono order|Newest first|Items shown|All dates|Dates/;
      const found: string[] = [];
      for (const element of document.body.querySelectorAll("*")) {
        const own = [...element.childNodes]
          .filter((node) => node.nodeType === Node.TEXT_NODE)
          .map((node) => node.textContent ?? "")
          .join("");
        for (const text of [
          own,
          element.getAttribute("aria-label") ?? "",
          element.getAttribute("title") ?? "",
        ])
          if (retired.test(text)) found.push(text.trim());
      }
      return found;
    });
  // Every control name or label that says Filter.
  const filterNames = (page: Page) =>
    page.evaluate(() =>
      [
        ...document.querySelectorAll(
          "button, input, [role=option], [role=radiogroup], [title]",
        ),
      ]
        .map(
          (element) =>
            element.getAttribute("aria-label") ??
            element.getAttribute("title") ??
            element.textContent ??
            "",
        )
        .filter((name) => /filter/i.test(name))
        .map((name) => name.trim()),
    );

  test("desktop Scope controls and segments use the glossary's words", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    await openGrid(page);
    const trigger = page.getByRole("button", {
      name: "Scope to a tag or feed",
      exact: true,
    });
    await expect(trigger).toBeVisible();
    await expect(
      page.getByRole("radiogroup", { name: "Window" }),
    ).toBeVisible();
    await expect(
      page.getByRole("radio", { name: "Latest", exact: true }),
    ).toBeChecked();
    await expect(
      page.getByRole("button", { name: "Scope to Daily" }).first(),
    ).toBeVisible();
    await expect.poll(() => filterNames(page)).toEqual([]);
    await expect.poll(() => retiredCopy(page)).toEqual([]);

    await trigger.click();
    await expect(
      page.getByRole("combobox", { name: "Scope to a tag or feed" }),
    ).toBeFocused();
    await expect.poll(() => filterNames(page)).toEqual([]);
    await page.getByRole("option", { name: /^Daily/ }).click();
    await expect(
      page.getByRole("radiogroup", { name: "Item order" }),
    ).toHaveAccessibleDescription("Latest only while scoped to a Feed");
    await expect.poll(() => retiredCopy(page)).toEqual([]);

    await page.locator('[data-item-id="Today unread"] .cell-main').click();
    await expect(
      openReader(page).getByRole("button", { name: "Scope to Daily" }),
    ).toBeVisible();
    await expect.poll(() => filterNames(page)).toEqual([]);
  });

  test("phone Scope controls, summary and sheet use the glossary's words", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await openGrid(page);
    const summaryName = "Filter: Latest, Window: All, Unread only, 30 items";
    await expect(
      page.getByRole("button", { name: "Scope to a tag or feed", exact: true }),
    ).toBeVisible();
    const feeds = page.getByRole("button", {
      name: "Scope to a feed",
      exact: true,
    });
    await expect(feeds).toBeVisible();
    const summary = page.locator(".header-filter-summary");
    await expect(summary).toHaveAccessibleName(summaryName);
    await expect.poll(() => filterNames(page)).toEqual([summaryName]);
    await expect.poll(() => retiredCopy(page)).toEqual([]);

    await feeds.click();
    await expect(
      page.getByRole("combobox", { name: "Scope to a feed", exact: true }),
    ).toBeFocused();
    await page.keyboard.press("Escape");

    // The Tag strip chip and the scoped trigger it leaves name the same Scope.
    const designScope = page.getByRole("button", {
      name: "Scope to #design, 30 items",
      exact: true,
    });
    await designScope.click();
    await expect(
      page.locator(".active-tag-chip .tag-chip-body"),
    ).toHaveAccessibleName("Scope to #design, 30 items");
    await expect(
      page.getByRole("button", { name: "Show all feeds", exact: true }),
    ).toBeVisible();
    await expect.poll(() => filterNames(page)).toEqual([summaryName]);

    await summary.click();
    const sheet = page.getByRole("dialog", { name: "Filter", exact: true });
    await expect(
      sheet.getByRole("radiogroup", { name: "Window" }),
    ).toBeVisible();
    await expect(sheet.locator(".filter-section-label")).toHaveText([
      "Order",
      "Window",
      "Reading status",
    ]);
    await expect(
      sheet.getByRole("radio", { name: "Latest", exact: true }),
    ).toBeChecked();
    await expect.poll(() => retiredCopy(page)).toEqual([]);
    await page.getByRole("button", { name: "Close filter" }).click();

    await page.keyboard.press("#");
    await page.getByRole("option", { name: /^Daily/ }).click();
    await expect(
      page.getByRole("button", {
        name: "Scope to Daily, 24 items",
        exact: true,
      }),
    ).toBeVisible();
    await summary.click();
    await expect(sheet.locator(".scope-order-lock")).toContainText(
      "Latest only while scoped to a Feed",
    );
    await expect.poll(() => retiredCopy(page)).toEqual([]);
  });
});

test.describe("the desktop Scope chip", () => {
  // Bone (#e8e6e1) stays bone on the dark header in both themes (DESIGN.md).
  const bone = "rgb(232, 230, 225)";
  // The visible text of every header element painted bone: the Scope chip
  // should be the only one.
  const boneObjects = (page: Page) =>
    page.locator(".app-header").evaluate((header, fill) => {
      const found: string[] = [];
      for (const element of header.querySelectorAll<HTMLElement>("*"))
        if (getComputedStyle(element).backgroundColor === fill)
          found.push(element.innerText.replace(/\s+/g, ""));
      return found;
    }, bone);
  const scopeTitle = (page: Page) => page.locator(".scope-cell__title");
  const showAllFeeds = (page: Page) =>
    page
      .locator(".app-header")
      .getByRole("button", { name: "Show all feeds", exact: true });

  for (const theme of ["dark", "light"] as const)
    test(`a Tag or Feed Scope is the one bone object in the ${theme} header`, async ({
      page,
    }) => {
      await page.setViewportSize({ width: 1280, height: 900 });
      await page.emulateMedia({ colorScheme: theme });
      await openGrid(page, false, true);
      await expect(
        page.getByRole("button", {
          name: "Scope to #design, 30 items",
          exact: true,
        }),
      ).toBeVisible();
      await expect.poll(() => boneObjects(page)).toEqual(["#design"]);

      await page.keyboard.press("#");
      await page.getByRole("option", { name: /^Daily/ }).click();
      await expect(
        page.getByRole("button", {
          name: "Scope to Daily, 24 items",
          exact: true,
        }),
      ).toBeVisible();
      await expect
        .poll(() => boneObjects(page))
        .toEqual([expect.stringContaining("Daily")]);
    });

  test("the chip's body opens the picker and keeps the Scope", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    await openGrid(page, false, true);
    await page
      .getByRole("button", { name: "Scope to #design, 30 items", exact: true })
      .click();
    await expect(
      page.getByRole("combobox", { name: "Scope to a tag or feed" }),
    ).toBeFocused();
    await expect(scopeTitle(page)).toHaveText("#design");
    await page.keyboard.press("Escape");
    await expect(
      page.getByRole("button", {
        name: "Scope to #design, 30 items",
        exact: true,
      }),
    ).toBeVisible();

    await page.keyboard.press("#");
    await page.getByRole("option", { name: /^Daily/ }).click();
    await page
      .getByRole("button", { name: "Scope to Daily, 24 items", exact: true })
      .click();
    await expect(
      page.getByRole("combobox", { name: "Scope to a feed", exact: true }),
    ).toBeFocused();
    await expect(scopeTitle(page)).toHaveText("Daily");
  });

  test("the chip's × shows all feeds", async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    await openGrid(page, false, true);
    await expect(scopeTitle(page)).toHaveText("#design");
    await showAllFeeds(page).click();
    await expect(scopeTitle(page)).toHaveText("All");
    await expect(
      page.getByRole("button", { name: "Scope to a tag or feed", exact: true }),
    ).toBeVisible();
  });

  test("both parts of the chip work by keyboard", async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    await openGrid(page, false, true);
    const body = page.getByRole("button", {
      name: "Scope to #design, 30 items",
      exact: true,
    });
    await body.focus();
    await page.keyboard.press("Enter");
    await expect(
      page.getByRole("combobox", { name: "Scope to a tag or feed" }),
    ).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(scopeTitle(page)).toHaveText("#design");

    await body.focus();
    await page.keyboard.press("Tab");
    await expect(showAllFeeds(page)).toBeFocused();
    await page.keyboard.press("Space");
    await expect(scopeTitle(page)).toHaveText("All");
    await expect(openReader(page)).toHaveCount(0);
  });
});

test.describe("the Unread switch and the header's state marks", () => {
  const lime = "rgb(214, 242, 75)";
  const deepMarker = "rgb(95, 122, 12)";
  // How far an element's text stands off the nearest opaque surface behind
  // it, as a WCAG contrast ratio, with every ancestor's opacity applied.
  const textContrast = (locator: ReturnType<Page["locator"]>) =>
    locator.evaluate((element) => {
      const rgb = (value: string) => (value.match(/[\d.]+/g) ?? []).map(Number);
      let alpha = 1;
      for (let node: Element | null = element; node; node = node.parentElement)
        alpha *= Number(getComputedStyle(node).opacity);
      let surface: number[] = [];
      for (
        let node: Element | null = element;
        node;
        node = node.parentElement
      ) {
        const [r, g, b, a = 1] = rgb(getComputedStyle(node).backgroundColor);
        if (a === 1) {
          surface = [r, g, b];
          break;
        }
      }
      const [r, g, b] = rgb(getComputedStyle(element).color);
      const text = [r, g, b].map(
        (channel, index) => channel * alpha + surface[index] * (1 - alpha),
      );
      const luminance = (color: number[]) => {
        const [lr, lg, lb] = color.map((channel) => {
          const c = channel / 255;
          return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
        });
        return 0.2126 * lr + 0.7152 * lg + 0.0722 * lb;
      };
      const [light, dark] = [luminance(text), luminance(surface)].sort(
        (a, b) => b - a,
      );
      return (light + 0.05) / (dark + 0.05);
    });

  test("at 1280px it sits 7px from the Window track and shows a check only when on", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    await openGrid(page);
    const track = page.getByRole("radiogroup", { name: "Window" });
    const unread = page.getByRole("switch", { name: "Unread", exact: true });
    await expect
      .poll(async () => {
        const [left, right] = await Promise.all([
          track.boundingBox(),
          unread.boundingBox(),
        ]);
        return left && right && right.x - (left.x + left.width);
      })
      .toBe(7);
    await expect(unread).toBeChecked();
    const check = unread.locator("svg");
    await expect(check).toBeVisible();
    await expect(check).toHaveCSS("color", lime);
    await unread.click();
    await expect(unread).not.toBeChecked();
    await expect(check).toHaveCount(0);
    await unread.click();
    await expect(check).toBeVisible();
  });

  test("hovering or focusing it shows a Tooltip with its shortcut, not a native title", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    await openGrid(page);
    const unread = page.getByRole("switch", { name: "Unread", exact: true });
    const tooltip = page.getByRole("tooltip").filter({ hasText: /^Unread/ });
    await expect(unread).not.toHaveAttribute("title");
    await expect(tooltip).toBeHidden();
    await unread.hover();
    await expect(tooltip).toBeVisible();
    await expect(tooltip.locator("kbd")).toHaveText("g → u · a");
    await page.mouse.move(640, 600);
    await expect(tooltip).toBeHidden();
    await page.getByRole("radio", { name: "All", exact: true }).focus();
    await page.keyboard.press("Tab");
    await expect(unread).toBeFocused();
    await expect(tooltip).toBeVisible();
  });

  for (const theme of ["dark", "light"] as const) {
    test(`segments keep lime and the switch's focus ring is the header's in the ${theme} theme`, async ({
      page,
    }) => {
      await page.emulateMedia({ colorScheme: theme });
      await page.setViewportSize({ width: 1280, height: 900 });
      await openGrid(page);
      for (const name of ["Latest", "All"])
        await expect
          .poll(() =>
            page
              .getByRole("radio", { name, exact: true })
              .evaluate(
                (element) =>
                  getComputedStyle(element, "::before").backgroundColor,
              ),
          )
          .toBe(lime);
      const ring = () =>
        page.evaluate(() => {
          const style = getComputedStyle(document.activeElement as Element);
          const outline =
            style.outlineStyle === "none"
              ? "none"
              : `${style.outlineStyle} ${style.outlineColor}`;
          return `${outline} | ${style.boxShadow}`;
        });
      const all = page.getByRole("radio", { name: "All", exact: true });
      await all.focus();
      await page.keyboard.press("Tab");
      await expect(
        page.getByRole("switch", { name: "Unread", exact: true }),
      ).toBeFocused();
      const switchRing = await ring();
      await page.keyboard.press("Shift+Tab");
      await expect(all).toBeFocused();
      const segmentRing = await ring();
      expect(switchRing).toContain(lime);
      expect(switchRing).toBe(segmentRing);
    });

    test(`a Feed Scope dims the locked Front Page in the ${theme} theme`, async ({
      page,
    }) => {
      await page.emulateMedia({ colorScheme: theme });
      await page.setViewportSize({ width: 1280, height: 900 });
      await openGrid(page);
      await page.keyboard.press("#");
      await page.getByRole("option", { name: /^Daily/ }).click();
      const locked = page.getByRole("radio", {
        name: "Front Page",
        exact: true,
      });
      await expect(locked).toBeDisabled();
      const open = page.getByRole("radio", { name: "Today", exact: true });
      await expect
        .poll(async () => {
          const [lockedContrast, openContrast] = await Promise.all([
            textContrast(locked.locator("span")),
            textContrast(open.locator("span")),
          ]);
          return lockedContrast / openContrast;
        })
        .toBeLessThan(0.5);
    });

    test(`the filter sheet's check reads on its surface in the ${theme} theme`, async ({
      page,
    }) => {
      await page.emulateMedia({ colorScheme: theme });
      await page.setViewportSize({ width: 390, height: 844 });
      await openGrid(page);
      await page.locator(".filter-button").click();
      const sheet = page.getByRole("dialog", { name: "Filter", exact: true });
      const check = sheet
        .getByRole("radio", { name: "Latest", exact: true })
        .locator("svg");
      await expect(check).toBeVisible();
      await expect(check).toHaveCSS(
        "color",
        theme === "light" ? deepMarker : lime,
      );
    });
  }
});

test.describe("one Tab stop per segment group", () => {
  // What the keyboard is on, as a screen reader would name it.
  const focusedStop = (page: Page) =>
    page.evaluate(() => {
      const element = document.activeElement as HTMLElement | null;
      if (!element?.closest(".app-header")) return null;
      const role =
        element.getAttribute("role") ?? element.tagName.toLowerCase();
      const name =
        element.getAttribute("aria-label") ??
        element.textContent?.trim().replace(/\s+/g, " ");
      return `${role} ${name}`;
    });

  // Every stop Tab makes from the header's first control until it leaves the
  // header.
  const headerStops = async (page: Page) => {
    await page.getByRole("link", { name: "Sema — back to top" }).focus();
    const stops: string[] = [];
    for (let stop = await focusedStop(page); stop !== null; ) {
      stops.push(stop);
      if (stops.length > 30) throw new Error(`Tab never left: ${stops}`);
      await page.keyboard.press("Tab");
      stop = await focusedStop(page);
    }
    return stops;
  };

  const radio = (page: Page, name: string) =>
    page.getByRole("radio", { name, exact: true });
  const cursor = (page: Page) =>
    page.evaluate(
      () =>
        document
          .querySelector(".grid-cell.focused")
          ?.getAttribute("data-item-id") ?? null,
    );

  // Before #109 the desktop header made 12 stops: one per segment.
  test("at 1280px Tab crosses the header in fewer stops, one per segment group", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    await openGrid(page);
    const stops = await headerStops(page);
    expect(stops.slice(0, 4)).toEqual([
      "a Sema — back to top",
      "radio Latest",
      "radio All",
      "switch Unread",
    ]);
    expect(stops.slice(-4)).toEqual([
      "button Search",
      "button Archive",
      expect.stringMatching(/^button Theme: /),
      "button Feeds & settings",
    ]);
    // The Scope control sits between them, one stop or more.
    const scope = stops.slice(4, -4);
    expect(scope.length).toBeGreaterThan(0);
    for (const stop of scope) expect(stop).toMatch(/^button .*(Scope|Feed)/);
    expect(stops.length).toBeLessThan(12);
  });

  test("Tab enters a group on its selected segment and the next Tab leaves it", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    await openGrid(page);
    await page.getByRole("link", { name: "Sema — back to top" }).focus();
    await page.keyboard.press("Tab");
    await expect(radio(page, "Latest")).toBeFocused();
    await page.keyboard.press("ArrowLeft");
    await expect(radio(page, "Front Page")).toBeFocused();
    await page.keyboard.press("Tab");
    await expect(radio(page, "All")).toBeFocused();
    await page.keyboard.press("ArrowLeft");
    await expect(radio(page, "Yesterday")).toBeFocused();
    await page.keyboard.press("Shift+Tab");
    await expect(radio(page, "Latest")).toBeFocused();
    await page.keyboard.press("Tab");
    await expect(radio(page, "All")).toBeFocused();
    await page.keyboard.press("Tab");
    await expect(
      page.getByRole("switch", { name: "Unread", exact: true }),
    ).toBeFocused();
    await expect(radio(page, "Latest")).toBeChecked();
    await expect(radio(page, "All")).toBeChecked();
  });

  test("arrow keys move focus within a group and change no selection", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    const requests = await openGrid(page);
    await expect(page.locator(".grid-cell").first()).toBeVisible();
    const before = await cursor(page);
    const sent = requests.length;
    await radio(page, "All").focus();
    for (const [key, name] of [
      ["ArrowRight", "Today"],
      ["ArrowDown", "Yesterday"],
      ["ArrowUp", "Today"],
      ["ArrowLeft", "All"],
      ["Home", "Today"],
      ["End", "All"],
    ]) {
      await page.keyboard.press(key);
      await expect(radio(page, name)).toBeFocused();
    }
    await radio(page, "Latest").focus();
    await page.keyboard.press("ArrowRight");
    await expect(radio(page, "Front Page")).toBeFocused();
    await expect(radio(page, "All")).toBeChecked();
    await expect(radio(page, "Latest")).toBeChecked();
    expect(await cursor(page)).toBe(before);
    expect(requests.length).toBe(sent);
  });

  test("Enter or Space selects the focused segment and opens no reader", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    await openGrid(page);
    const noReader = () => expect(page.locator(".reader")).toHaveCount(0);
    await radio(page, "All").focus();
    await page.keyboard.press("ArrowRight");
    await page.keyboard.press("Enter");
    await expect(radio(page, "Today")).toBeChecked();
    await expect(radio(page, "Today")).toBeFocused();
    await noReader();
    await page.keyboard.press("ArrowRight");
    await page.keyboard.press(" ");
    await expect(radio(page, "Yesterday")).toBeChecked();
    await noReader();
    await radio(page, "Latest").focus();
    await page.keyboard.press("ArrowLeft");
    await page.keyboard.press("Enter");
    await expect(radio(page, "Front Page")).toBeChecked();
    await noReader();
  });

  test("a Feed Scope's locked order is skipped and can't be selected", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    await openGrid(page);
    await page.keyboard.press("#");
    await page.getByRole("option", { name: /^Daily/ }).click();
    const locked = radio(page, "Front Page");
    await expect(locked).toBeDisabled();
    const stops = await headerStops(page);
    expect(stops.slice(0, 3)).toEqual([
      "a Sema — back to top",
      "radio All",
      "switch Unread",
    ]);
    await radio(page, "All").focus();
    await page.keyboard.press("Shift+Tab");
    await expect(
      page.getByRole("link", { name: "Sema — back to top" }),
    ).toBeFocused();
    await locked.click({ force: true });
    await expect(locked).not.toBeChecked();
    await expect(radio(page, "Latest")).toBeChecked();
  });
});
