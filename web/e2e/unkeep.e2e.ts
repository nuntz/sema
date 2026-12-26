import { stubGridAPI } from "./grid-header";
import { openReader } from "./reader";
import { expect, type Page, test } from "./test";

// Unkeep is optimistic, with the one Undo a clear uses (#141). Its request is
// held until that Undo ends, so Undo works even past an Item's Live Window,
// where the server deletes the Item during the request.

const feeds = [
  {
    feed_id: "review",
    title: "Review",
    url: "https://example.com/feed",
    connector: "rss",
    tags: [],
  },
];

// stubGridAPI signs in at 2026-09-08T02:00Z: an Item published on 1 September
// is a day short of its seven, one published on 30 August is past them.
const inside = "2026-09-01T12:00:00Z";
const past = "2026-08-30T12:00:00Z";

const kept = (id: string, published_ts: string) => ({
  item_id: id,
  feed_id: "review",
  feed_title: "Review",
  connector: "rss",
  url: `https://example.com/${id}`,
  title: `Title of ${id}`,
  summary: `Summary of ${id}`,
  summary_source: "feed",
  published_ts,
  fetched_ts: published_ts,
  has_body: false,
  extract_quality: 0.8,
  score: 0.5,
  size: "M",
  read: false,
  signal: 1,
  hearted: true,
  archived: true,
  hearted_ts: "2026-09-02T12:00:00Z",
});

/** The focusable part of an Item's cell, where the Cursor's focus sits. */
const cellControl = (page: Page, id: string) =>
  page.locator(`[data-item-id="${id}"] .cell-main`);

/** Every heart request the page made, with whether it asked to outlive the
 * page and what it asked for. */
async function heartRequests(page: Page) {
  return page.evaluate(() =>
    (
      window as unknown as {
        heartFetches: { url: string; keepalive: boolean; body: string }[];
      }
    ).heartFetches.map(({ url, keepalive, body }) => ({
      id: decodeURIComponent(url.split("/").at(-2) ?? ""),
      hearted: JSON.parse(body).hearted as boolean,
      keepalive,
    })),
  );
}

/** Opens the Archive holding Kept `one`, `two` and `three`, published at
 * `published`, with the Cursor and focus on `two`, recording every heart
 * request for `heartRequests`; `failHearts` answers them with a 500. */
async function openArchive(
  page: Page,
  { published = inside, failHearts = false } = {},
) {
  const archive = ["one", "two", "three"].map((id) => kept(id, published));
  await page.addInitScript(() => {
    const native = window.fetch.bind(window);
    const log: { url: string; keepalive: boolean; body: string }[] = [];
    Object.assign(window, { heartFetches: log });
    window.fetch = (input, init) => {
      const url = String(input instanceof Request ? input.url : input);
      if (url.endsWith("/heart"))
        log.push({
          url,
          keepalive: init?.keepalive === true,
          body: String(init?.body),
        });
      return native(input, init);
    };
  });
  await stubGridAPI(page, {
    profile: { heart_count: archive.length },
    feeds: () => feeds,
    counts: () => ({ review: { all: 3, unread: 0 } }),
    items: () => [],
    archive: () => archive,
    answer: async (_request, url, route) => {
      // Search finds `two` among the Kept Items.
      if (url.pathname === "/api/search") {
        await route.fulfill({
          json: { matches: { window: [], archive: [archive[1]] } },
        });
        return true;
      }
      if (!url.pathname.endsWith("/heart")) return false;
      if (failHearts) {
        await route.fulfill({ status: 500, json: { error: "boom" } });
        return true;
      }
      await route.fulfill({ json: { hearted: false, heart_count: 2 } });
      return true;
    },
  });
  await page.goto("/");
  await page.keyboard.press("g");
  await page.keyboard.press("r");
  const two = page.locator('[data-item-id="two"]');
  await expect(two).toBeVisible();
  // The Cursor starts on `one`; the arrow moves it, and focus, to `two`.
  await cellControl(page, "one").focus();
  await page.keyboard.press("ArrowRight");
  await expect(cellControl(page, "two")).toBeFocused();
  // Time moves only as each test runs it on, so a busy machine can't end an
  // 8s Undo before the test looks.
  await page.clock.pauseAt(await page.evaluate(() => Date.now() + 1_000));
}

/** Presses `key`, then runs the paused clock on through the frames that
 * move focus and the toast. */
async function press(page: Page, key: string) {
  await page.keyboard.press(key);
  await page.clock.runFor(100);
}

const undoToast = (page: Page) => page.locator(".finish-undo-toast");

/** The Archive's cells, in order. */
const archiveOrder = (page: Page) =>
  page
    .locator(".grid-cell")
    .evaluateAll((cells) =>
      cells.map((cell) => cell.getAttribute("data-item-id")),
    );

// Past its Live Window the server deletes an Unkept Item, so the stub's
// Items are published either side of it, as the store's tests rewrite `ttl`
// (CODING_STANDARDS Items). Either way nothing is sent until the Undo ends.
for (const { window, published, copy } of [
  { window: "inside", published: inside, copy: "Unkept" },
  {
    window: "past",
    published: past,
    copy: "Unkept · Expires when this closes",
  },
]) {
  test.describe(`an Item ${window} its Live Window`, () => {
    test("f in the Archive Unkeeps at once, sending nothing, and the cell leaves", async ({
      page,
    }) => {
      await openArchive(page, { published });
      await press(page, "f");
      await expect(undoToast(page).locator("> span")).toHaveText(copy);
      await expect(page.locator('[data-item-id="two"]')).toHaveCount(0);
      await expect(page.locator(".grid-cell")).toHaveCount(2);
      // The Cursor moves on to the cell that takes its place.
      await expect(cellControl(page, "three")).toBeFocused();
      // Most of the Undo later, still showing, an Unkeep sent at once or on
      // any timer short of the Undo's would be in the log.
      await page.clock.runFor(7_000);
      await expect(undoToast(page)).toBeVisible();
      await expect.poll(() => heartRequests(page)).toEqual([]);
    });

    for (const key of ["u", "Control+z"]) {
      test(`${key} puts the Item back in its place, Kept, with the Cursor and focus on it, and sends nothing`, async ({
        page,
      }) => {
        await openArchive(page, { published });
        await press(page, "f");
        await expect(page.locator('[data-item-id="two"]')).toHaveCount(0);
        await press(page, key);
        await expect(undoToast(page)).toHaveCount(0);
        await expect
          .poll(() => archiveOrder(page))
          .toEqual(["one", "two", "three"]);
        await expect(cellControl(page, "two")).toBeFocused();
        await expect(
          page
            .locator('[data-item-id="two"]')
            .getByRole("button", { name: "Kept (f to unkeep)", exact: true }),
        ).toHaveAttribute("aria-pressed", "true");
        await page.clock.runFor(10_000);
        await expect.poll(() => heartRequests(page)).toEqual([]);
      });
    }

    test("once its 8s Undo ends, the Unkeep is sent once", async ({ page }) => {
      await openArchive(page, { published });
      await press(page, "f");
      await expect(undoToast(page)).toBeVisible();
      await page.clock.runFor(7_000);
      await expect.poll(() => heartRequests(page)).toEqual([]);
      await page.clock.runFor(1_500);
      await expect(undoToast(page)).toHaveCount(0);
      await expect
        .poll(() => heartRequests(page))
        .toEqual([{ id: "two", hearted: false, keepalive: false }]);
      await page.clock.runFor(10_000);
      await expect
        .poll(() => heartRequests(page))
        .toEqual([{ id: "two", hearted: false, keepalive: false }]);
      await expect(page.locator('[data-item-id="two"]')).toHaveCount(0);
    });

    test("hiding the page sends the held Unkeep, to outlive the page", async ({
      page,
    }) => {
      await openArchive(page, { published });
      await press(page, "f");
      await expect(undoToast(page)).toBeVisible();
      await page.evaluate(() => {
        Object.defineProperty(document, "visibilityState", {
          configurable: true,
          get: () => "hidden",
        });
        document.dispatchEvent(new Event("visibilitychange"));
      });
      await expect
        .poll(() => heartRequests(page))
        .toEqual([{ id: "two", hearted: false, keepalive: true }]);
    });
  });
}

test("a failed Unkeep brings the Item back as Kept, with its error", async ({
  page,
}) => {
  await openArchive(page, { failHearts: true });
  await press(page, "f");
  await expect(page.locator('[data-item-id="two"]')).toHaveCount(0);
  await page.clock.runFor(8_500);
  await expect(page.locator(".link-toast.error")).toContainText(
    "Couldn't Unkeep Title of two",
  );
  await expect.poll(() => archiveOrder(page)).toEqual(["one", "two", "three"]);
  await expect(
    page
      .locator('[data-item-id="two"]')
      .getByRole("button", { name: "Kept (f to unkeep)", exact: true }),
  ).toHaveAttribute("aria-pressed", "true");
});

// On the live grid neither waits for an Undo, so each is sent, and fails, at
// once.
for (const { action, hearted, label, toast } of [
  {
    action: "Keep",
    hearted: false,
    label: "Open Title of live, 10 hours left",
    toast: "Couldn’t keep this Item",
  },
  {
    action: "Unkeep",
    hearted: true,
    label: "Open Title of live, boosted, kept",
    toast: "Couldn’t Unkeep this Item",
  },
]) {
  test(`a failed ${action} on the live grid puts the Item back, with its error`, async ({
    page,
  }) => {
    const item = {
      ...kept("live", inside),
      hearted,
      archived: false,
      signal: hearted ? 1 : 0,
    };
    await stubGridAPI(page, {
      feeds: () => feeds,
      counts: () => ({ review: { all: 1, unread: 1 } }),
      items: () => [item],
      answer: async (_request, url, route) => {
        if (!url.pathname.endsWith("/heart")) return false;
        await route.fulfill({ status: 500, json: { error: "boom" } });
        return true;
      },
    });
    await page.goto("/");
    await cellControl(page, "live").focus();
    await page.keyboard.press("f");
    await expect(page.locator(".link-toast.error > span")).toHaveText(toast);
    // The Open label says "kept" at any width; a narrow cell folds Keep away.
    await expect(cellControl(page, "live")).toHaveAccessibleName(label);
  });
}

/** The Keep control the reader shows at this width. */
const readerKeep = (page: Page) =>
  openReader(page)
    .getByRole("button", { name: "Keep", exact: true })
    .filter({ visible: true });

test("Unkeep from the reader gives the same Undo", async ({ page }) => {
  await openArchive(page);
  await press(page, "Enter");
  await expect(readerKeep(page)).toHaveAttribute("aria-pressed", "true");
  await readerKeep(page).click();
  await expect(undoToast(page).locator("> span")).toHaveText("Unkept");
  await expect(readerKeep(page)).toHaveAttribute("aria-pressed", "false");

  await undoToast(page).getByRole("button", { name: "Undo" }).click();
  // A pointer's Undo fades the toast out.
  await page.clock.runFor(10_000);
  await expect(undoToast(page)).toHaveCount(0);
  await expect(readerKeep(page)).toHaveAttribute("aria-pressed", "true");
  await expect(openReader(page)).toBeVisible();
  await expect.poll(() => heartRequests(page)).toEqual([]);
});

test("Unkeep from Search gives the same Undo", async ({ page }) => {
  await openArchive(page);
  await press(page, "/");
  await page.keyboard.type("two");
  await page.clock.runFor(1_000);
  const result = page
    .locator(".search-results .result-cell")
    .filter({ hasText: "Title of two" });
  const keep = result.getByRole("button", { name: "Keep", exact: true });
  await expect(keep).toHaveClass(/selected/);
  // A result's actions show while it is hovered.
  await result.hover();
  await keep.click();
  await expect(undoToast(page).locator("> span")).toHaveText("Unkept");
  await expect(keep).not.toHaveClass(/selected/);

  await undoToast(page).getByRole("button", { name: "Undo" }).click();
  // A pointer's Undo fades the toast out.
  await page.clock.runFor(10_000);
  await expect(undoToast(page)).toHaveCount(0);
  await expect(keep).toHaveClass(/selected/);
  await expect.poll(() => heartRequests(page)).toEqual([]);
});

test("a 320px phone shows the past-window copy whole", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 568 });
  await openArchive(page, { published: past });
  await press(page, "f");
  const message = undoToast(page).locator("> span");
  await expect(message).toHaveText("Unkept · Expires when this closes");
  await expect
    .poll(() =>
      message.evaluate((span) => span.scrollWidth <= span.clientWidth),
    )
    .toBe(true);
  // Undo stays inside the toast beside the wrapped message.
  await expect
    .poll(() =>
      undoToast(page).evaluate((toast) => {
        const undo = toast.querySelector("button");
        return (
          !!undo &&
          undo.getBoundingClientRect().right <=
            toast.getBoundingClientRect().right
        );
      }),
    )
    .toBe(true);
});
