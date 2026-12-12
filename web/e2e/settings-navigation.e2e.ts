import { phoneViewportMaxWidth } from "../src/viewport";
import { expectTabWraps } from "./focus";
import { nextPageTop, pageUpLanding } from "./grid-paging";
import { resizeGrid } from "./grid-resize";
import { openReader } from "./reader";
import { settledScrollExtent } from "./scroll-extent";
import { expect, type Page, test } from "./test";

type AppState = { itemRequests: number; readBatchRequests: number };

const profile = {
  email: "reader@example.com",
  created_at: "2026-01-01T00:00:00Z",
  order_pref: "interest",
  tag_pref: "tech",
  heart_count: 0,
};

const model = {
  explicit_count: 0,
  liked_count: 0,
  disliked_count: 0,
  implicit_count: 0,
};

const feed = {
  feed_id: "tech-feed",
  url: "https://example.com/feed.xml",
  connector: "rss",
  title: "Tech feed",
  tags: ["tech"],
  muted: false,
  hide_shorts: false,
  always_generate: false,
  fetch_interval_h: 1,
  last_fetch_at: "2026-08-25T18:00:00Z",
  error_count: 0,
  next_fetch_at: "2026-08-25T19:00:00Z",
  prior: 0,
  prior_signals: 0,
  status: "ok",
  item_count: 80,
  extraction_sample: 0,
};

const items = Array.from({ length: 80 }, (_, index) => ({
  item_id: `item-${index}`,
  feed_id: feed.feed_id,
  feed_title: feed.title,
  connector: "rss",
  url: `https://example.com/items/${index}`,
  title: `A sufficiently descriptive fixture item number ${index}`,
  summary: "Fixture summary text for keyboard navigation coverage.",
  summary_source: "feed",
  published_ts: new Date(
    Date.UTC(2026, 7, 25, 18, 0, 0) - index * 60_000,
  ).toISOString(),
  fetched_ts: new Date(
    Date.UTC(2026, 7, 25, 18, 0, 0) - index * 60_000,
  ).toISOString(),
  has_body: false,
  extract_quality: 0,
  score: 1 - index / 100,
  size: index % 7 === 0 ? "L" : index % 3 === 0 ? "M" : "S",
  read: index >= 64,
  signal: 0,
  hearted: false,
}));

interface OpenAppOptions {
  initialItems?: typeof items;
  initialCursor?: string;
  pagination?: { items: typeof items; nextCursor?: string };
  polledItems?: typeof items;
  archiveItems?: typeof items;
  readAnchor?: { item_id: string; published_ts: string };
}

async function openApp(
  page: Page,
  options: OpenAppOptions = {},
): Promise<AppState> {
  await page.clock.setFixedTime(new Date("2026-08-26T18:00:00Z"));
  const state = { itemRequests: 0, readBatchRequests: 0 };
  await page.addInitScript(() => localStorage.setItem("sema.signed-in", "1"));
  await page.route("**/api/**", async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (!url.pathname.startsWith("/api/")) {
      await route.continue();
      return;
    }
    if (request.method() !== "GET") {
      if (url.pathname === "/api/items/read-batch") {
        state.readBatchRequests++;
      }
      await route.fulfill({ status: 204 });
      return;
    }
    if (url.pathname === "/api/me") {
      await route.fulfill({
        json: { profile, heart_count: 0, signal_count: 0, model },
      });
      return;
    }
    if (url.pathname === "/api/feeds") {
      await route.fulfill({ json: { feeds: [feed] } });
      return;
    }
    if (url.pathname === "/api/items") {
      state.itemRequests++;
      const includeRead = url.searchParams.get("include_read") === "true";
      const cursor = url.searchParams.get("cursor");
      const responseItems = cursor
        ? (options.pagination?.items ?? [])
        : state.itemRequests === 1
          ? (options.initialItems ?? items)
          : (options.polledItems ?? options.initialItems ?? items);
      await route.fulfill({
        json: {
          items: includeRead
            ? responseItems
            : responseItems.filter((item) => !item.read),
          next_cursor: cursor
            ? (options.pagination?.nextCursor ?? null)
            : state.itemRequests === 1
              ? (options.initialCursor ?? null)
              : null,
          ...(options.readAnchor ? { read_anchor: options.readAnchor } : {}),
        },
      });
      return;
    }
    if (url.pathname === "/api/archive") {
      await route.fulfill({
        json: { items: options.archiveItems ?? [], next_cursor: null },
      });
      return;
    }
    await route.fulfill({ json: {} });
  });
  await page.goto("/");
  await expect(page.locator(".grid-scroll")).toBeVisible();
  await expect(
    page.getByRole("button", { name: /^Scope to #tech\b/ }),
  ).toBeVisible();
  return state;
}

for (const archive of [false, true]) {
  test(`c copies a Reddit link in the ${archive ? "Archive" : "live"} grid`, async ({
    page,
    context,
  }) => {
    const redditItem = {
      ...items[0],
      connector: "reddit",
      url: "https://www.reddit.com/r/example/comments/one/title/",
      hearted: archive,
      archived: archive,
    };
    await context.grantPermissions(["clipboard-read", "clipboard-write"]);
    await openApp(page, {
      initialItems: [redditItem],
      archiveItems: [redditItem],
    });
    if (archive)
      await page.getByRole("button", { name: "Archive", exact: true }).click();
    await page.locator(".grid-cell").first().hover();
    await page.keyboard.press("c");
    await expect(page.locator(".link-toast")).toHaveText("Link copied");
    await expect
      .poll(() => page.evaluate(() => navigator.clipboard.readText()))
      .toBe(redditItem.url);
    expect(context.pages()).toHaveLength(1);
  });
}

test("desktop grid actions appear only while their cell is hovered", async ({
  page,
}) => {
  const keptItems = items.map((item, index) => ({
    ...item,
    hearted: index === 0,
  }));
  await openApp(page, { initialItems: keptItems });
  const cell = page.locator(".grid-cell").first();
  const actions = cell.locator(".cell-actions button.more");
  const marker = cell.locator(".kept-marker");

  await expect(cell).toHaveClass(/focused/);
  await expect(marker).toHaveCount(1);
  await expect(marker).toHaveCSS("opacity", "1");
  await expect(actions).toHaveCSS("opacity", "0");
  await expect(actions).toHaveCSS("pointer-events", "none");

  await cell.hover();
  await expect(marker).toHaveCSS("opacity", "0");
  await expect(actions).toHaveCSS("opacity", "1");
  await expect(actions).toHaveCSS("pointer-events", "auto");

  await page.locator(".app-header").hover();
  await expect(cell).toHaveClass(/focused/);
  await expect(marker).toHaveCSS("opacity", "1");
  await expect(actions).toHaveCSS("opacity", "0");
  await expect(actions).toHaveCSS("pointer-events", "none");

  await cell.getByRole("button", { name: "More actions" }).focus();
  await expect(marker).toHaveCSS("opacity", "0");
  await expect(actions).toHaveCSS("opacity", "1");
  await expect(actions).toHaveCSS("pointer-events", "auto");

  await page.getByRole("switch", { name: "Unread", exact: true }).uncheck();
  const allCell = page.locator(".grid-cell").first();
  await expect(allCell).toHaveClass(/all-items-cell/);
  await expect(allCell.locator(".kept-marker")).toHaveCSS("opacity", "1");
  await expect(allCell.locator(".cell-actions button.more")).toHaveCSS(
    "opacity",
    "0",
  );
});

test("Reddit grid cells omit decorative corner glyphs", async ({ page }) => {
  const redditItems = items.map((item, index) => {
    if (index === 0)
      return {
        ...item,
        connector: "reddit",
        post_type: "image",
        media_url: "/media/reddit-image.webp",
        media_w: 800,
        media_h: 600,
        external_url: "https://example.com/reddit-image",
      };
    if (index === 1)
      return {
        ...item,
        connector: "reddit",
        post_type: "video",
        media_type: "video",
        media_url: "/media/reddit-video.webp",
        media_w: 1280,
        media_h: 720,
        external_url: "https://v.redd.it/video",
      };
    return item;
  });
  await openApp(page, { initialItems: redditItems });

  await expect(
    page.locator('[data-item-id="item-0"] .destination-glyph'),
  ).toHaveCount(0);
  await expect(
    page.locator('[data-item-id="item-1"] .destination-glyph'),
  ).toHaveCount(0);
});

test("desktop-width touch profiles do not force grid actions visible", async ({
  browser,
}) => {
  const archiveItems = items.map((item) => ({ ...item, hearted: true }));
  const context = await browser.newContext({
    hasTouch: true,
    viewport: { width: 1280, height: 720 },
  });
  const page = await context.newPage();

  try {
    await openApp(page, { archiveItems });
    await expect
      .poll(() => page.evaluate(() => matchMedia("(pointer: coarse)").matches))
      .toBe(true);
    const actions = page
      .locator(".grid-cell")
      .first()
      .locator(".cell-actions button.more");
    await expect(actions).toHaveCSS("opacity", "0");
    await expect(actions).toHaveCSS("pointer-events", "none");

    await page.getByRole("button", { name: "Archive", exact: true }).click();
    const archiveCell = page.locator(".grid-cell").first();
    const heart = archiveCell.getByRole("button", {
      name: "Kept (f to unkeep)",
      pressed: true,
      exact: true,
    });
    const more = archiveCell.getByRole("button", { name: "More actions" });
    await expect(heart).toHaveCSS("width", "26px");
    await expect(heart).toHaveCSS("height", "26px");
    await expect(more).toHaveCSS("width", "26px");
    await expect(more).toHaveCSS("height", "26px");
    // The corner's Kept marker is the cell's one Kept form, so Keep, as
    // Unkeep, stays hidden with the rest of the row (#180).
    await expect(heart).toHaveCSS("opacity", "0");
    await expect(more).toHaveCSS("opacity", "0");
    await expect(archiveCell.locator(".cell-corner > .kept-marker")).toHaveCSS(
      "opacity",
      "1",
    );
  } finally {
    await context.close();
  }
});

test("desktop archive actions appear only while their cell is hovered", async ({
  page,
}) => {
  const archiveItems = items.map((item) => ({
    ...item,
    hearted: true,
    signal: 1,
  }));
  await openApp(page, { archiveItems });
  await page.getByRole("button", { name: "Archive", exact: true }).click();

  const cell = page.locator(".grid-cell").first();
  const actions = cell.locator(".cell-actions button.more");
  const marker = cell.locator(".kept-marker");
  await expect(cell).toHaveClass(/archive-cell/);
  await expect(cell).toHaveAttribute("data-signal", "0");
  await expect(cell).not.toHaveAttribute("data-signal-fresh");
  await expect(cell.locator(".signal-mobile-chip")).toHaveCount(0);

  await expect(marker).toHaveCount(1);
  await expect(marker).toHaveCSS("opacity", "1");
  await expect(actions).toHaveCSS("opacity", "0");
  await expect(actions).toHaveCSS("pointer-events", "none");

  // The Archive's Kept marker leads the kept age in the corner, clear of
  // the actions, so it stays while they show (#95).
  await expect(cell.locator(".cell-corner .kept-marker")).toHaveCount(1);
  await cell.hover();
  await expect(actions).toHaveCSS("opacity", "1");
  await expect(actions).toHaveCSS("pointer-events", "auto");
  await expect(marker).toHaveCSS("opacity", "1");

  await page.locator(".app-header").hover();
  await expect(marker).toHaveCSS("opacity", "1");
  await expect(actions).toHaveCSS("opacity", "0");
  await expect(actions).toHaveCSS("pointer-events", "none");
});

for (const width of [390, 1280]) {
  test(`archive reader hides ranking actions at ${width}px`, async ({
    page,
  }) => {
    const archiveItems = items.map((item) => ({
      ...item,
      hearted: true,
      archived: true,
      signal: -1,
    }));
    await openApp(page, { archiveItems });
    let signalRequests = 0;
    page.on("request", (request) => {
      if (request.url().includes("/signal") && request.method() !== "GET")
        signalRequests++;
    });
    await page.getByRole("button", { name: "Archive", exact: true }).click();
    await page.setViewportSize({ width, height: 800 });
    const cell = page.locator(".grid-cell").first();
    await expect(cell).toHaveAttribute("data-signal", "0");
    await expect(cell.locator(".signal-mobile-chip, .signal-why")).toHaveCount(
      0,
    );
    // A phone Archive cell shows no Signal chip, so its Kept marker stands
    // alone (#84).
    if (width === 390) await expect(cell.locator(".kept-marker")).toBeVisible();
    await cell.locator("button.cell-main").click();
    await expect(page.locator(".app-header--reader")).toBeVisible();
    await expect(
      page.locator(
        '.app-header--reader [data-action="boost"], .app-header--reader [data-action="bury"], .reader-bottom-actions [data-action="boost"], .reader-bottom-actions [data-action="bury"]',
      ),
    ).toHaveCount(0);
    const keep =
      width < phoneViewportMaxWidth
        ? page
            .locator(".reader-bottom-actions")
            .getByRole("button", { name: "Keep", pressed: true, exact: true })
        : page.locator(".chrome-group--judge button");
    await expect(keep).toBeVisible();
    await page.keyboard.press("+");
    await page.keyboard.press("-");
    await expect(page.locator(".signal-hint")).toHaveCount(0);
    expect(signalRequests).toBe(0);
    await expect(page.locator(".reader")).toHaveCSS(
      "transform",
      "matrix(1, 0, 0, 1, 0, 0)",
    );
    await expect(page.locator(".app-header--reader")).toHaveCSS(
      "height",
      width < phoneViewportMaxWidth ? "44px" : "56px",
    );
    await page.screenshot({ path: `/tmp/sema-archive-reader-${width}.png` });
  });
}

test("empty unread grid omits the end divider and zero-item action", async ({
  page,
}) => {
  const state = await openApp(page, {
    initialItems: [],
    polledItems: items,
    readAnchor: {
      item_id: "caught-up-anchor",
      published_ts: "2026-08-25T17:00:00.000Z",
    },
  });
  const endCard = page.locator(".end-of-feed");

  await expect(endCard).toHaveClass(/empty-grid/);
  await expect(endCard).toHaveCSS("border-top-width", "0px");
  await expect(page.getByRole("button", { name: /read & clear/ })).toHaveCount(
    0,
  );
  await expect(page.getByRole("button", { name: "Clear grid" })).toHaveCount(0);

  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await expect.poll(() => state.itemRequests).toBeGreaterThanOrEqual(2);
  await expect(page.locator(".new-items-pill")).toContainText("new");
  await expect(endCard).toHaveCSS("border-top-width", "0px");
});

test("new items remain visible while the unread grid is scrolled", async ({
  page,
}) => {
  const incoming = {
    ...items[0],
    item_id: "new-item",
    title: "A newly fetched item",
    url: "https://example.com/items/new",
    published_ts: "2026-08-25T19:00:00.000Z",
    fetched_ts: "2026-08-25T19:00:00.000Z",
  };
  const state = await openApp(page, {
    initialItems: items,
    polledItems: [incoming, ...items],
  });
  const scrollTop = await setMidScroll(page);

  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await expect.poll(() => state.itemRequests).toBeGreaterThanOrEqual(2);

  const pill = page.getByRole("button", { name: "1 new" });
  await expect(pill).toBeVisible();
  await expect
    .poll(() =>
      pill.evaluate((element) => {
        const rect = element.getBoundingClientRect();
        return rect.top >= 56 && rect.bottom <= window.innerHeight;
      }),
    )
    .toBe(true);
  await expect
    .poll(() =>
      page.locator(".grid-scroll").evaluate((element) => element.scrollTop),
    )
    .toBe(scrollTop);
});

test("pagination keeps settled visible grid rows mounted", async ({ page }) => {
  const state = await openApp(page, {
    initialItems: items.slice(0, 30),
    initialCursor: "page-2",
    pagination: { items: items.slice(30, 50) },
  });
  expect(state.itemRequests).toBe(1);

  const scroller = page.locator(".grid-scroll");
  const canvas = page.locator(".virtual-canvas");
  const initialHeight = await canvas.evaluate(
    (element) => element.getBoundingClientRect().height,
  );
  const probe = await scroller.evaluate((element) => {
    const target = Math.max(
      1,
      element.scrollHeight - element.clientHeight * 3 + 2,
    );
    const row = [...element.querySelectorAll<HTMLElement>(".grid-row")].find(
      (candidate) =>
        candidate.offsetTop + candidate.offsetHeight >= target &&
        candidate.offsetTop <= target + element.clientHeight,
    );
    const cell = row?.querySelector<HTMLElement>(".grid-cell");
    const itemID = cell?.dataset.itemId;
    if (!cell || !itemID)
      throw new Error("stable pagination probe unavailable");
    cell.setAttribute("data-mount-probe", "preserved");
    return { itemID, target };
  });
  const probeCell = page.locator(`[data-item-id="${probe.itemID}"]`);

  await scroller.evaluate((element, target) => {
    element.scrollTop = target;
  }, probe.target);

  await expect.poll(() => state.itemRequests).toBe(2);
  await expect
    .poll(() =>
      canvas.evaluate((element) => element.getBoundingClientRect().height),
    )
    .not.toBe(initialHeight);
  await expect(probeCell).toHaveAttribute("data-mount-probe", "preserved");
});

test("pill insertion returns a cleared grid to its new rows", async ({
  page,
}) => {
  const prior = {
    ...items[0],
    item_id: "stale-before-clear",
    title: "Stale before clear",
    url: "https://example.com/stale-before-clear",
  };
  const incoming = items.slice(0, 2).map((item, index) => ({
    ...item,
    item_id: `new-after-clear-${index}`,
    title: `New after clear ${index}`,
    url: `https://example.com/new-after-clear/${index}`,
    published_ts: `2026-08-25T19:0${index}:00.000Z`,
    fetched_ts: `2026-08-25T19:0${index}:00.000Z`,
    read: false,
  }));
  const state = await openApp(page, {
    initialItems: [prior],
    polledItems: [...incoming, prior],
  });
  const scroller = page.locator(".grid-scroll");
  const priorCell = page.locator(`[data-item-id="${prior.item_id}"]`);
  await expect(priorCell).toHaveCount(1);
  await priorCell.hover();
  await page.keyboard.press("m");
  await expect(priorCell).toHaveClass(/read/);
  await page.keyboard.press("Shift+G");
  await page.getByRole("button", { name: "Clear grid" }).click();
  await expect(page.locator(".grid-cell")).toHaveCount(0);

  await scroller.evaluate(
    () =>
      new Promise<void>((resolve) => {
        requestAnimationFrame(() =>
          requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
        );
      }),
  );

  await scroller.evaluate((element) => {
    const canvas = element.querySelector<HTMLElement>(".virtual-canvas");
    if (!canvas) throw new Error("virtual canvas unavailable");
    canvas.style.minHeight = `${element.clientHeight + 20}px`;
    element.scrollTop = 16;
  });
  await expect
    .poll(() => scroller.evaluate((element) => element.scrollTop))
    .toBe(16);

  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await expect.poll(() => state.itemRequests).toBeGreaterThanOrEqual(2);
  await page.getByRole("button", { name: "2 new" }).click();

  await expect
    .poll(() => scroller.evaluate((element) => element.scrollTop))
    .toBe(0);
  await expect(page.locator(".grid-cell")).toHaveCount(2);
  await expect
    .poll(() =>
      page
        .locator(".grid-cell")
        .evaluateAll((elements) =>
          elements.map((element) => element.getAttribute("data-item-id")),
        ),
    )
    .toEqual(incoming.map((item) => item.item_id));
});

async function setMidScroll(page: Page): Promise<number> {
  const scroller = page.locator(".grid-scroll");
  await scroller.evaluate((element) => {
    element.scrollTop = Math.min(1_200, element.scrollHeight / 2);
  });
  const top = await scroller.evaluate((element) => element.scrollTop);
  expect(top).toBeGreaterThan(0);
  return top;
}

for (const tab of ["Unread", "All"] as const) {
  test(`g s then Escape twice restores the ${tab} grid without refetching`, async ({
    page,
  }) => {
    const state = await openApp(page);
    if (tab === "All") {
      await page.getByRole("switch", { name: "Unread", exact: true }).uncheck();
      await expect(page.getByRole("radio", { name: "All" })).toHaveAttribute(
        "aria-checked",
        "true",
      );
      await expect.poll(() => state.itemRequests).toBe(2);
    }
    const scrollTop = await setMidScroll(page);
    const requestsBeforeSettings = state.itemRequests;

    await page.keyboard.press("g");
    await page.keyboard.press("s");
    await expect(page.locator(".feeds-view")).toBeVisible();
    await expect(
      page.getByRole("searchbox", { name: "Search feeds" }),
    ).toBeFocused();
    await page.keyboard.press("Escape");
    await page.keyboard.press("Escape");

    await expect(page.locator(".grid-scroll")).toBeVisible();
    await expect(
      page.getByRole(tab === "Unread" ? "switch" : "radio", {
        name: tab,
        exact: true,
      }),
    ).toHaveAttribute("aria-checked", "true");
    await expect(
      page.getByRole("button", { name: /^Scope to #tech\b/ }),
    ).toBeVisible();
    await expect
      .poll(() =>
        page.locator(".grid-scroll").evaluate((element) => element.scrollTop),
      )
      .toBe(scrollTop);
    expect(state.itemRequests).toBe(requestsBeforeSettings);
  });
}

test("grid loads images within its bounded prefetch margin", async ({
  page,
}) => {
  await page.route("**/fixture-image/*", (route) =>
    route.fulfill({
      contentType: "image/svg+xml",
      body: '<svg xmlns="http://www.w3.org/2000/svg" width="640" height="480"><rect width="640" height="480" fill="teal"/></svg>',
    }),
  );
  await openApp(page, {
    initialItems: items.map((item) => ({
      ...item,
      media_url: `/fixture-image/${item.item_id}.svg`,
      media_w: 640,
      media_h: 480,
    })),
  });
  const grid = page.locator(".grid-scroll");
  await expect
    .poll(() =>
      grid.evaluate((element) => {
        const bounds = element.getBoundingClientRect();
        const images = [
          ...element.querySelectorAll<HTMLImageElement>(".grid-cell > img"),
        ];
        const nextPage = images.filter((image) => {
          const rect = image.getBoundingClientRect();
          return (
            rect.bottom >= bounds.bottom &&
            rect.top < bounds.bottom + Math.min(240, element.clientHeight / 4)
          );
        });
        return (
          nextPage.length > 0 &&
          nextPage.every((image) => image.complete && image.naturalWidth > 0)
        );
      }),
    )
    .toBe(true);
  // The prefetch margin is mounted; the rest of the feed stays virtualized.
  const mounted = await grid.locator(".grid-cell").count();
  expect(mounted).toBeLessThan(64);
  await expect
    .poll(() => grid.evaluate((element) => element.scrollTop))
    .toBe(0);
  const lastRowBottom = await grid
    .locator(".grid-row")
    .last()
    .evaluate((row) => row.getBoundingClientRect().bottom);
  const nextPageBottom = await grid.evaluate(
    (element) =>
      element.getBoundingClientRect().bottom +
      Math.min(240, element.clientHeight / 4),
  );
  expect(lastRowBottom).toBeGreaterThanOrEqual(nextPageBottom);
});

for (const reducedMotion of ["no-preference", "reduce"] as const) {
  test(`grid page scrolling respects ${reducedMotion} motion preference`, async ({
    page,
  }) => {
    await page.emulateMedia({ reducedMotion });
    await openApp(page);
    const grid = page.locator(".grid-scroll");
    const target = await nextPageTop(grid);
    await grid.evaluate((element, target) => {
      element.addEventListener("scroll", () => {
        if (element.scrollTop > 0 && element.scrollTop < target)
          element.setAttribute("data-intermediate-scroll", "true");
      });
    }, target);
    await page.keyboard.press("Space");
    await expect
      .poll(() => grid.evaluate((element) => element.scrollTop))
      .toBe(target);
    expect(await grid.getAttribute("data-intermediate-scroll")).toBe(
      reducedMotion === "reduce" ? null : "true",
    );
  });
}

test("grid page keys preserve partial rows without requiring grid focus", async ({
  page,
}) => {
  await openApp(page);
  await page.locator("body").click({ position: { x: 1, y: 1 } });
  const grid = page.locator(".grid-scroll");
  const height = await grid.evaluate((element) => element.clientHeight);
  const scrollTop = () => grid.evaluate((element) => element.scrollTop);

  const firstPage = await nextPageTop(grid);
  expect(firstPage).toBeLessThan(height);
  await page.keyboard.press("Space");
  await expect.poll(scrollTop).toBe(firstPage);
  const secondPage = await nextPageTop(grid);
  await page.keyboard.press("PageDown");
  await expect.poll(scrollTop).toBe(secondPage);
  await page.keyboard.press("Shift+Space");
  await expect
    .poll(() => pageUpLanding(grid, secondPage))
    .toMatchObject({ withinPage: true });
  await page.keyboard.press("PageUp");
  await expect.poll(scrollTop).toBe(0);

  await page.keyboard.press("?");
  await page.keyboard.press("PageDown");
  expect(await scrollTop()).toBe(0);
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "Search", exact: true }).focus();
  await page.keyboard.press("Space");
  await expect(
    page.getByRole("searchbox", { name: "Search live and Kept Items" }),
  ).toBeVisible();
  expect(await scrollTop()).toBe(0);
});

test("Space pages a keyboard-focused cell while Enter and o open it", async ({
  page,
}) => {
  await openApp(page);
  await page.keyboard.press("j");
  await expect(page.locator(".grid-cell.focused .cell-main")).toBeFocused();
  const originalID = await page
    .locator(".grid-cell.focused")
    .getAttribute("data-item-id");
  const grid = page.locator(".grid-scroll");
  const top = await grid.evaluate((element) => element.scrollTop);
  const firstPage = await nextPageTop(grid);
  await page.keyboard.press("Space");
  await expect
    .poll(() => grid.evaluate((element) => element.scrollTop))
    .toBe(firstPage);
  await expect(page.locator(".reader")).toHaveCount(0);
  await expect(page.locator(".grid-cell.focused")).not.toHaveAttribute(
    "data-item-id",
    originalID ?? "",
  );
  await expect(page.locator(".grid-cell.focused .cell-main")).toBeFocused();
  await expect(page.locator(".grid-cell.focused")).toBeInViewport();
  const afterSpaceID = await page
    .locator(".grid-cell.focused")
    .getAttribute("data-item-id");
  const secondPage = await nextPageTop(grid);
  await page.keyboard.press("PageDown");
  await expect
    .poll(() => grid.evaluate((element) => element.scrollTop))
    .toBe(secondPage);
  await expect(page.locator(".grid-cell.focused")).not.toHaveAttribute(
    "data-item-id",
    afterSpaceID ?? "",
  );
  await expect(page.locator(".grid-cell.focused .cell-main")).toBeFocused();
  await expect(page.locator(".grid-cell.focused")).toBeInViewport();
  await page.keyboard.press("PageUp");
  await expect
    .poll(() => pageUpLanding(grid, secondPage))
    .toMatchObject({ withinPage: true });
  await expect(page.locator(".grid-cell.focused .cell-main")).toBeFocused();
  await expect(page.locator(".grid-cell.focused")).toBeInViewport();
  await page.keyboard.press("Shift+Space");
  await expect
    .poll(() => grid.evaluate((element) => element.scrollTop))
    .toBe(top);
  await expect(page.locator(".reader")).toHaveCount(0);
  await expect(page.locator(".grid-cell.focused .cell-main")).toBeFocused();
  await expect(page.locator(".grid-cell.focused")).toBeInViewport();
  const title = await page.locator(".grid-cell.focused h2").innerText();
  await page.keyboard.press("Enter");
  await expect(openReader(page)).toBeVisible();
  await expect(page.locator(".reader h1")).toHaveText(title);
  await page.keyboard.press("Escape");
  await expect(page.locator(".reader")).toHaveCount(0);
  await page.keyboard.press("o");
  await expect(openReader(page)).toBeVisible();
});

for (const eventType of ["wheel", "touchmove"]) {
  test(`${eventType} scrolling cancels pending keyboard page focus`, async ({
    page,
  }) => {
    await openApp(page);
    await page.keyboard.press("j");
    const control = page.locator(".grid-cell.focused .cell-main");
    await expect(control).toBeFocused();
    const originalID = await page
      .locator(".grid-cell.focused")
      .getAttribute("data-item-id");
    const grid = page.locator(".grid-scroll");
    const destination = await grid.evaluate((element, type) => {
      const destination = element.scrollTop + element.clientHeight;
      document.activeElement?.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: " ",
          bubbles: true,
          cancelable: true,
        }),
      );
      element.dispatchEvent(new Event(type));
      element.scrollTo({ top: destination, behavior: "instant" });
      return destination;
    }, eventType);
    await expect
      .poll(() => grid.evaluate((element) => element.scrollTop))
      .toBe(destination);
    await page.evaluate(
      () =>
        new Promise<void>((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
        ),
    );
    await expect(page.locator(".grid-cell.focused")).toHaveAttribute(
      "data-item-id",
      originalID ?? "",
    );
    await expect(control).toBeFocused();
  });
}

for (const width of [1280, 390]) {
  test(`grid page keys stop at the content boundaries at ${width}px`, async ({
    page,
  }) => {
    await openApp(page);
    await resizeGrid(page, width, 420);
    const grid = page.locator(".grid-scroll");
    const maxTop = await settledScrollExtent(grid);
    await grid.evaluate((element, maxTop) => {
      element.scrollTop = maxTop - 40;
      for (const method of ["scrollBy", "scrollTo"] as const) {
        element[method] = new Proxy(element[method], {
          apply(target, thisArg, args) {
            const top =
              typeof args[0] === "number" ? args[1] : (args[0]?.top ?? 0);
            const destination =
              method === "scrollBy" ? element.scrollTop + top : top;
            element.setAttribute(
              "data-scroll-destination",
              String(destination),
            );
            element.setAttribute(
              "data-scroll-requests",
              String(Number(element.getAttribute("data-scroll-requests")) + 1),
            );
            return Reflect.apply(target, thisArg, args);
          },
        });
      }
    }, maxTop);
    await page.keyboard.press("Space");
    await expect
      .poll(() => grid.evaluate((element) => element.scrollTop))
      .toBe(maxTop);
    await expect(grid).toHaveAttribute(
      "data-scroll-destination",
      String(maxTop),
    );
    const downRequests = await grid.getAttribute("data-scroll-requests");
    for (const key of ["Space", "Space", "PageDown"])
      await page.keyboard.press(key);
    await expect(grid).toHaveAttribute(
      "data-scroll-requests",
      downRequests as string,
    );
    await expect
      .poll(() => grid.evaluate((element) => element.scrollTop))
      .toBe(maxTop);
    await expect(page.locator(".end-of-feed")).toBeInViewport();
    await expect(grid).toHaveCSS("overscroll-behavior-y", "none");

    await grid.evaluate((element) => {
      element.scrollTop = 40;
    });
    await page.keyboard.press("Shift+Space");
    await expect
      .poll(() => grid.evaluate((element) => element.scrollTop))
      .toBe(0);
    await expect(grid).toHaveAttribute("data-scroll-destination", "0");
    const upRequests = await grid.getAttribute("data-scroll-requests");
    for (const key of ["Shift+Space", "PageUp"]) await page.keyboard.press(key);
    await expect(grid).toHaveAttribute(
      "data-scroll-requests",
      upRequests as string,
    );
  });
}

test("shift+G focuses the end action and g g returns to the top", async ({
  page,
}) => {
  await openApp(page);

  await page.keyboard.press("Shift+G");
  await expect
    .poll(() =>
      page.locator(".grid-scroll").evaluate((element) => element.scrollTop),
    )
    .toBeGreaterThan(0);
  await expect(
    page.getByRole("button", { name: /read & clear/ }),
  ).toBeFocused();

  await page.keyboard.press("g");
  await page.keyboard.press("g");
  await expect
    .poll(() =>
      page.locator(".grid-scroll").evaluate((element) => element.scrollTop),
    )
    .toBe(0);

  await expect(
    page.locator('.settings-trigger + [role="tooltip"] kbd'),
  ).toHaveText("g → s");
  await page.keyboard.press("?");
  await expect(
    page.locator(".key-row").filter({ hasText: "g → s" }),
  ).toContainText("Feeds & settings");
  await expect(
    page.locator(".key-row").filter({ hasText: "End / Shift+G" }),
  ).toContainText("Go to caught-up card");
});

test("finish and clear focuses the empty grid and u restores it", async ({
  page,
}) => {
  await openApp(page);
  await page
    .locator(".app-header")
    .getByRole("button", { name: "Show all feeds", exact: true })
    .click();
  await expect(page.locator(".loading-screen")).toHaveCount(0);
  await page.keyboard.press("Shift+G");

  const action = page.getByRole("button", {
    name: "Mark the rest read & clear",
  });
  const scroller = page.locator(".grid-scroll");
  // Shift+G lands at the end once the grid stops growing; snapshot it there.
  await expect
    .poll(() =>
      scroller.evaluate(
        (element) =>
          element.scrollHeight - element.clientHeight - element.scrollTop,
      ),
    )
    .toBeLessThan(1);
  const scrollBeforeClear = await scroller.evaluate(
    (element) => element.scrollTop,
  );
  await action.click();

  await expect(page.locator(".grid-cell")).toHaveCount(0);
  await expect(page.locator(".end-of-feed")).toHaveClass(/empty-grid/);
  await expect(
    page.getByRole("heading", { name: "You're all caught up" }),
  ).toBeVisible();
  await expect(page.locator(".grid-scroll")).toBeFocused();
  await expect(page.locator(".finish-undo-toast")).toContainText(
    "grid cleared",
  );

  await page.keyboard.press("u");

  await expect(page.locator(".finish-undo-toast")).toHaveCount(0);
  await expect(page.locator(".end-of-feed")).not.toHaveClass(/empty-grid/);
  await expect
    .poll(() =>
      page.locator(".grid-scroll").evaluate((element) => element.scrollTop),
    )
    .toBe(scrollBeforeClear);
  await page.keyboard.press("Shift+G");
  await expect(action).toBeFocused();
});

test("clear-only restores the all-read grid without a read batch", async ({
  page,
}) => {
  const state = await openApp(page, { initialItems: items.slice(0, 3) });
  const cells = page.locator(".grid-cell");
  await expect(cells).toHaveCount(3);
  const originalIDs = await cells.evaluateAll((elements) =>
    elements.map((element) => element.getAttribute("data-item-id") ?? ""),
  );

  for (const id of originalIDs) {
    const cell = page.locator(`[data-item-id="${id}"]`);
    await cell.hover();
    await page.keyboard.press("m");
    await expect(cell).toHaveClass(/read/);
  }
  const focusedID = originalIDs[1];
  await page.locator(`[data-item-id="${focusedID}"]`).hover();

  await page.keyboard.press("Shift+G");
  const endCard = page.locator(".end-of-feed");
  const action = page.getByRole("button", { name: "Clear grid" });
  await expect(endCard).toHaveClass(/finish-card--all-read/);
  await expect(
    page.getByRole("heading", {
      name: "All caught up — everything here is already read",
    }),
  ).toBeVisible();
  await expect(endCard).toContainText(
    "Clearing marks nothing — it just empties the grid.",
  );
  await expect(page.locator(".finish-card__mark")).toHaveCSS("width", "22px");
  await expect(action).toBeFocused();
  const scrollBeforeClear = await page
    .locator(".grid-scroll")
    .evaluate((element) => element.scrollTop);
  expect(scrollBeforeClear).toBeGreaterThan(0);

  await action.click();

  await expect(cells).toHaveCount(0);
  await expect(page.locator(".finish-undo-toast > span")).toHaveText(
    "Grid cleared",
  );
  expect(state.readBatchRequests).toBe(0);

  await page.keyboard.press("u");

  await expect(cells).toHaveCount(3);
  await expect
    .poll(() =>
      cells.evaluateAll((elements) =>
        elements.map((element) => element.getAttribute("data-item-id") ?? ""),
      ),
    )
    .toEqual(originalIDs);
  await expect(page.locator(".grid-cell.focused")).toHaveAttribute(
    "data-item-id",
    focusedID,
  );
  await expect
    .poll(() =>
      page.locator(".grid-scroll").evaluate((element) => element.scrollTop),
    )
    .toBe(scrollBeforeClear);
  expect(state.readBatchRequests).toBe(0);
});

test("Settings inputs consume Escape and suppress g s while typing", async ({
  page,
}) => {
  await openApp(page);
  await page.keyboard.press("g");
  await page.keyboard.press("s");

  const search = page.getByRole("searchbox", { name: "Search feeds" });
  await expect(search).toBeFocused();
  await expect(search).toHaveValue("");
  await page.keyboard.type("Techgs");
  await expect(search).toHaveValue("Techgs");
  await expect(page.locator(".feeds-view")).toBeVisible();
  await search.press("Escape");
  await expect(page.locator(".feeds-view")).toBeVisible();
  await expect(search).toHaveValue("");
  await expect(search).not.toBeFocused();
  await page.keyboard.press("Escape");
  await expect(page.locator(".grid-scroll")).toBeVisible();

  await page.keyboard.press("g");
  await page.keyboard.press("s");

  await expect(search).toBeFocused();
  await page.getByRole("button", { name: "Add feed" }).click();
  const address = page.getByPlaceholder("example.com");
  await address.press("g");
  await address.press("s");
  await expect(address).toHaveValue("gs");
  await expect(page.locator(".feeds-view")).toBeVisible();
  await expect(page.getByRole("dialog", { name: "Add feed" })).toBeVisible();

  await address.press("Escape");
  await expect(page.getByRole("dialog", { name: "Add feed" })).toBeHidden();
  await expect(page.locator(".feeds-view")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.locator(".grid-scroll")).toBeVisible();
});

// The keymap keeps Tab inside it with keepTabInside (#155).
test("the keymap keeps Tab inside it", async ({ page }) => {
  await openApp(page);
  await page.keyboard.press("?");
  const keymap = page.getByRole("dialog", { name: "Keyboard", exact: true });
  await expectTabWraps(
    page,
    keymap.getByRole("button", { name: "Close · Esc" }),
    keymap.getByRole("checkbox", { name: "Letter and symbol shortcuts" }),
  );
});

test("Add feed explains that Sema can't follow subreddits", async ({
  page,
}) => {
  await openApp(page);
  const discovered: string[] = [];
  await page.route("**/api/feeds/discover", async (route) => {
    discovered.push(route.request().postDataJSON().url);
    await route.fulfill({
      status: 422,
      json: {
        error:
          "Reddit ended its public feeds, so Sema can’t follow subreddits.",
        kind: "reddit_ended",
      },
    });
  });
  await page.keyboard.press("g");
  await page.keyboard.press("s");
  await page.getByRole("button", { name: "Add feed" }).click();
  const address = page.getByPlaceholder("example.com");
  await address.fill("r/castles");
  await address.press("Enter");

  const error = page.getByRole("alert");
  await expect(error).toContainText(
    "Reddit ended its public feeds, so Sema can’t follow subreddits.",
  );
  await expect(
    error.getByRole("button", { name: "Edit address" }),
  ).toBeFocused();
  expect(discovered).toEqual(["r/castles"]);
});

test("g s toggles Settings back to the cached grid", async ({ page }) => {
  const state = await openApp(page);
  const scrollTop = await setMidScroll(page);
  const requestsBeforeSettings = state.itemRequests;

  await page.keyboard.press("g");
  await page.keyboard.press("s");
  await expect(page.locator(".feeds-view")).toBeVisible();
  await page.keyboard.press("Escape");
  await page.keyboard.press("g");
  await page.keyboard.press("s");

  await expect(page.locator(".grid-scroll")).toBeVisible();
  await expect
    .poll(() =>
      page.locator(".grid-scroll").evaluate((element) => element.scrollTop),
    )
    .toBe(scrollTop);
  expect(state.itemRequests).toBe(requestsBeforeSettings);
});
