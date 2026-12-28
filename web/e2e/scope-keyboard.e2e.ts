import { compactHeaderMaxWidth } from "../src/viewport";
import { restingHover } from "./focus";
import {
  type GridAPI,
  itemCounts,
  type Profile,
  stubGridAPI,
} from "./grid-header";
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

const kept = {
  ...item("Wire kept", "wire"),
  signal: 1,
  hearted: true,
  archived: true,
  hearted_ts: "2026-09-02T12:00:00Z",
};

interface Stub {
  patches: Record<string, unknown>[];
  itemRequests: URL[];
}

/** Opens the live grid at `width`, remembering `profile`'s Scope, and records
 * every profile patch and grid request; `answer` answers a request first, and
 * `listed` is the Feed list the picker offers. */
async function openGrid(
  page: Page,
  width: number,
  profile: Profile = {},
  answer?: GridAPI["answer"],
  listed = feeds,
): Promise<Stub> {
  const stub: Stub = { patches: [], itemRequests: [] };
  await stubGridAPI(page, {
    profile,
    feeds: () => listed,
    counts: () => itemCounts(listed),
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
    archive: (url) => {
      const tag = url.searchParams.get("tag");
      return tag && tag !== "tech" ? [] : [kept];
    },
    answer: async (request, url, route) => {
      if (await answer?.(request, url, route)) return true;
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

// Entering the Archive by key puts the Archive control in the slot of the
// control that had focus, so focus goes to it, the Archive chip's ×, rather
// than to the page (#193).
for (const [width, from] of [
  [390, "the filter summary"],
  [1280, "an order segment"],
] as const) {
  test(`at ${width}px, Shift+A from ${from} leaves focus on the Archive control`, async ({
    page,
  }) => {
    await openGrid(page, width);
    const header = page.locator(".app-header");
    const start =
      width < compactHeaderMaxWidth
        ? header.getByRole("button", { name: /^Filter: / })
        : header
            .getByRole("radiogroup", { name: "Item order" })
            .getByRole("radio", { name: "Front Page" });
    await start.focus();
    await page.keyboard.press("Shift+A");
    await expect(page.locator('[data-item-id="Wire kept"]')).toBeVisible();
    await expect(start).toHaveCount(0);
    await expect(
      header.getByRole("button", { name: "Leave the Archive", exact: true }),
    ).toBeFocused();
  });
}

// g then u leaves the Archive as its × does, so focus on the × goes to the
// control that takes its slot (#193).
for (const width of [390, 1280]) {
  const compact = width < compactHeaderMaxWidth;
  test(`at ${width}px, g then u from Leave the Archive leaves focus on the ${compact ? "filter summary" : "order group"}`, async ({
    page,
  }) => {
    await openGrid(page, width);
    await page.keyboard.press("Shift+A");
    const header = page.locator(".app-header");
    const leave = header.getByRole("button", {
      name: "Leave the Archive",
      exact: true,
    });
    await expect(page.locator('[data-item-id="Wire kept"]')).toBeVisible();
    await leave.focus();
    await page.keyboard.press("g");
    await page.keyboard.press("u");
    await expect(leave).toHaveCount(0);
    await expect(page.locator('[data-item-id="Daily one"]')).toBeVisible();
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

/** Whether focus is on a grid cell's control. */
const cellFocused = (page: Page) =>
  page.evaluate(() =>
    Boolean(document.activeElement?.closest("[data-item-id]")),
  );

/** Where focus is: in the header (its Tag strip included), else elsewhere. */
const focusPlace = (page: Page) =>
  page.evaluate(() =>
    document.activeElement?.closest(".app-header, .tag-strip")
      ? "header"
      : "elsewhere",
  );

// The settle moves focus only off a header control the change took with it:
// a change by key from a grid cell, whose reload takes the cell, leaves focus
// where the grid's own rules put it, never in the header (#193).
for (const width of [1280, 390]) {
  test.describe(`at ${width}px, a change by key from a grid cell keeps focus out of the header`, () => {
    test("entering the Archive by Shift+A", async ({ page }) => {
      await openGrid(page, width);
      await page.keyboard.press("ArrowRight");
      await expect.poll(() => cellFocused(page)).toBe(true);
      await page.keyboard.press("Shift+A");
      await expect(page.locator('[data-item-id="Wire kept"]')).toBeVisible();
      expect(await focusPlace(page)).toBe("elsewhere");
    });

    test("leaving the Archive by g then u", async ({ page }) => {
      await openGrid(page, width);
      await page.keyboard.press("Shift+A");
      await expect(page.locator('[data-item-id="Wire kept"]')).toBeVisible();
      await page.keyboard.press("ArrowRight");
      await expect.poll(() => cellFocused(page)).toBe(true);
      await page.keyboard.press("g");
      await page.keyboard.press("u");
      await expect(page.locator('[data-item-id="Daily one"]')).toBeVisible();
      expect(await focusPlace(page)).toBe("elsewhere");
    });

    test("dropping the Scope by Esc", async ({ page }) => {
      await openGrid(page, width, { tag_pref: "tech" });
      await page.keyboard.press("ArrowRight");
      await expect.poll(() => cellFocused(page)).toBe(true);
      await page.keyboard.press("Escape");
      await expect(page.locator('[data-item-id="Daily one"]')).toBeVisible();
      expect(await focusPlace(page)).toBe("elsewhere");
    });
  });
}

// Archive changes by key run in the order they were pressed, each reading the
// mode it changes from once the pending Reads have flushed: a second Shift+A
// pressed during a slow flush leaves the Archive the first enters, a second
// g then r stays in it, and a mixed pair ends where its last key asks (#193).
for (const [name, keys, archived] of [
  ["Shift+A twice", ["Shift+A", "Shift+A"], false],
  ["g then r twice", ["g", "r", "g", "r"], true],
  ["g then r, then Shift+A,", ["g", "r", "Shift+A"], false],
  ["Shift+A, then g then u,", ["Shift+A", "g", "u"], false],
] as const) {
  test(`${name} during a slow Read flush ${archived ? "stays in" : "enters and leaves"} the Archive`, async ({
    page,
  }) => {
    let release = () => {};
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    let flushes = 0;
    await openGrid(page, 1280, {}, async (_request, url, route) => {
      if (url.pathname !== "/api/items/read-batch") return false;
      flushes++;
      await held;
      await route.fulfill({ status: 204 });
      return true;
    });
    // Clear marks the grid Read, pending until the Archive change flushes it.
    await page
      .getByRole("button", {
        name: /^(Mark the rest read & clear|Clear grid)$/,
      })
      .click();
    await expect(page.locator('[data-item-id="Daily one"]')).toHaveCount(0);
    // Clear focuses the grid in a frame, and a focus move cancels a pending
    // g prefix, so the keys wait for it.
    await expect(page.locator(".grid-scroll")).toBeFocused();
    for (const key of keys) await page.keyboard.press(key);
    await expect.poll(() => flushes).toBe(1);
    release();
    const leave = page
      .locator(".app-header")
      .getByRole("button", { name: "Leave the Archive", exact: true });
    if (archived) {
      await expect(page.locator('[data-item-id="Wire kept"]')).toBeVisible();
      await expect(leave).toBeVisible();
    } else {
      await expect(page.locator('[data-item-id="Daily one"]')).toBeVisible();
      await expect(leave).toHaveCount(0);
    }
  });
}

// The wait for an earlier key's flush covers only pending Reads' flushes: an
// Item's own Read write, still in flight, doesn't hold up the next reload.
test("a slow Read write of one Item doesn't hold up an Unread change", async ({
  page,
}) => {
  let release = () => {};
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  let writes = 0;
  const stub = await openGrid(page, 1280, {}, async (_request, url, route) => {
    if (!/^\/api\/items\/[^/]+\/read$/.test(url.pathname)) return false;
    writes++;
    await held;
    await route.fulfill({ status: 204 });
    return true;
  });
  await page.keyboard.press("ArrowRight");
  await expect.poll(() => cellFocused(page)).toBe(true);
  await page.keyboard.press("m");
  await expect.poll(() => writes).toBe(1);
  const requests = stub.itemRequests.length;
  await page.keyboard.press("g");
  await page.keyboard.press("u");
  await expect.poll(() => stub.itemRequests.length).toBeGreaterThan(requests);
  release();
});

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

// 30 Tags of one Feed each, #tag-01 to #tag-30, beside #design and #tech:
// more than the picker shows at once on either side of #tag-15.
const longList = [
  ...feeds,
  ...Array.from({ length: 30 }, (_, index) => {
    const name = `tag-${String(index + 1).padStart(2, "0")}`;
    return {
      ...feeds[1],
      feed_id: name,
      title: `Feed ${name}`,
      tags: [name],
      item_count: 1,
    };
  }),
];

const pickerList = (page: Page) => page.locator(".grid-tag-menu");

/** Where the picker's highlighted row sits in the part of the list that
 * shows: its name, how far its middle is from the list's, in rows, and whether
 * all of it shows. */
const highlightedRow = (page: Page) =>
  pickerList(page).evaluate((list) => {
    const row = list.querySelector(".highlighted");
    if (!row) return { name: "none", rowsOff: Number.NaN, shown: false };
    const outer = list.getBoundingClientRect();
    const inner = row.getBoundingClientRect();
    const off = (inner.top + inner.bottom) / 2 - (outer.top + outer.bottom) / 2;
    return {
      name: row.querySelector(":scope > span:not(.source-badge)")?.textContent,
      rowsOff: Math.round(off / inner.height),
      shown:
        inner.height > 0 &&
        inner.top >= outer.top &&
        inner.bottom <= outer.bottom,
    };
  });

/** Opens the grid in the Scope of `profile`, from `longList`, with an Item. */
const openLongList = (
  page: Page,
  width: number,
  profile: Profile,
  answer?: GridAPI["answer"],
) =>
  openGrid(
    page,
    width,
    profile,
    async (request, url, route) => {
      if (await answer?.(request, url, route)) return true;
      if (url.pathname !== "/api/items") return false;
      await route.fulfill({
        json: { items: [item("Wire one", "wire")], next_cursor: null },
      });
      return true;
    },
    longList,
  );

/** Opens the picker from #tag-15's chip, with its row in the middle. */
async function openCentred(page: Page) {
  await scopeChip(page, "#tag-15").click();
  await expect
    .poll(() => highlightedRow(page))
    .toEqual({ name: "tag-15", rowsOff: 0, shown: true });
}

for (const width of [1280, 390]) {
  for (const [name, profile] of [
    ["tag-15", { tag_pref: "tag-15" }],
    ["Feed tag-15", { feed_pref: "tag-15" }],
  ] as const) {
    test(`at ${width}px, after a Clear, the picker opens with ${name} in the middle of a long list`, async ({
      page,
    }) => {
      await openLongList(page, width, profile);
      await page
        .getByRole("button", { name: "Mark the rest read & clear" })
        .click();
      await expect(page.locator("[data-item-id]")).toHaveCount(0);
      // Clearing opens nothing by itself.
      await expect(pickerList(page)).toHaveCount(0);

      await page.locator(".tag-chip-body").click();
      await expect
        .poll(() => highlightedRow(page))
        .toEqual({ name, rowsOff: 0, shown: true });
    });
  }
}

// Unscoped, or in the first or last Scope, the list opens at that end of its
// scroll, with the highlighted row in view.
for (const [name, profile, end] of [
  ["design", {}, "top"],
  ["design", { tag_pref: "design" }, "top"],
  ["Wire", { feed_pref: "wire" }, "bottom"],
] as const) {
  test(`the picker opens on ${name} at the ${end} of a long list, ${Object.keys(profile)[0] ?? "unscoped"}`, async ({
    page,
  }) => {
    await openLongList(page, 1280, profile);
    await page.keyboard.press("#");
    await expect
      .poll(() => highlightedRow(page))
      .toMatchObject({ name, shown: true });
    await expect
      .poll(() =>
        pickerList(page).evaluate((list) => {
          if (list.scrollHeight <= list.clientHeight) return "no scroll";
          if (list.scrollTop === 0) return "top";
          const left = list.scrollHeight - list.clientHeight - list.scrollTop;
          return left < 1 ? "bottom" : `${left}px left`;
        }),
      )
      .toBe(end);
  });
}

test("the picker keeps its place when the counts it asked for arrive", async ({
  page,
}) => {
  let opened = false;
  let release = () => {};
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  await openLongList(
    page,
    1280,
    { tag_pref: "tag-15" },
    async (_request, url, route) => {
      if (!opened || url.pathname !== "/api/feeds/counts") return false;
      await held;
      await route.fulfill({
        json: {
          feeds: itemCounts(
            longList.map((feed) => ({ ...feed, item_count: 7 })),
          ),
        },
      });
      return true;
    },
  );
  opened = true;
  await openCentred(page);

  // The user has scrolled on by three rows before the counts land.
  await pickerList(page).evaluate((list) => {
    const row = list.querySelector<HTMLElement>(".highlighted");
    list.scrollTop += 3 * (row?.offsetHeight ?? 0);
  });
  const moved = { name: "tag-15", rowsOff: -3, shown: true };
  await expect.poll(() => highlightedRow(page)).toEqual(moved);
  release();
  await expect(
    page.getByRole("option", { name: /^tag-15\b/ }).locator("small"),
  ).toHaveText("7");
  await expect.poll(() => highlightedRow(page)).toEqual(moved);
});

for (const [button, name, profile] of [
  ["Scope to a tag or feed", "tag-15", { tag_pref: "tag-15" }],
  ["Scope to a feed", "Feed tag-15", { feed_pref: "tag-15" }],
] as const) {
  test(`at 390px, the Tag strip's "${button}" opens the picker with ${name} in the middle`, async ({
    page,
  }) => {
    await openLongList(page, 390, profile);
    await page
      .locator(".tag-strip")
      .getByRole("button", { name: button, exact: true })
      .click();
    await expect
      .poll(() => highlightedRow(page))
      .toEqual({ name, rowsOff: 0, shown: true });
  });
}

for (const width of [1280, 390]) {
  test(`at ${width}px, the arrow keys keep the picker's highlighted row in view, round both ends`, async ({
    page,
  }) => {
    await openLongList(page, width, { tag_pref: "tag-15" });
    await openCentred(page);

    const press = async (key: string, times: number, name: string) => {
      for (let count = 0; count < times; count++)
        await page.keyboard.press(key);
      await expect
        .poll(() => highlightedRow(page))
        .toMatchObject({ name, shown: true });
    };
    await press("ArrowDown", 9, "tag-24");
    await press("ArrowUp", 20, "tag-04");
    // Up past the first row, #design, to the last, and down past it again.
    await press("ArrowUp", 5, "Wire");
    await press("ArrowDown", 1, "design");
    // The first row brings the "Tags" heading above it back too.
    await expect
      .poll(() => pickerList(page).evaluate((list) => list.scrollTop))
      .toBe(0);
  });
}

test("a mouse at rest over the picker leaves the highlight to the arrow keys", async ({
  page,
}) => {
  await openLongList(page, 1280, { tag_pref: "tag-15" });
  await openCentred(page);

  // A hover highlights the row under it and scrolls nothing.
  const before = await pickerList(page).evaluate((list) => list.scrollTop);
  await page.getByRole("option", { name: /^tag-17\b/ }).hover();
  await expect
    .poll(() => highlightedRow(page))
    .toEqual({ name: "tag-17", rowsOff: 2, shown: true });
  await expect
    .poll(() => pickerList(page).evaluate((list) => list.scrollTop))
    .toBe(before);

  // The list scrolls rows past the mouse, which must not take the highlight.
  for (const next of ["tag-18", "tag-19", "tag-20", "tag-21", "tag-22"]) {
    await page.keyboard.press("ArrowDown");
    await restingHover(page);
    await expect
      .poll(() => highlightedRow(page))
      .toMatchObject({ name: next, shown: true });
  }
});

test("typing in the picker shows its matches from the first", async ({
  page,
}) => {
  await openLongList(page, 1280, { tag_pref: "tag-15" });
  await openCentred(page);
  // Still a long list: every Tag but #design and #tech matches.
  await page.keyboard.type("tag");
  await expect(page.getByRole("option", { name: /^design\b/ })).toHaveCount(0);
  await expect
    .poll(() => highlightedRow(page))
    .toMatchObject({ name: "tag-01", shown: true });
});

const undoToast = (page: Page) => page.locator(".finish-undo-toast");
const undoButton = (page: Page) =>
  undoToast(page).getByRole("button", { name: "Undo", exact: true });

/** Expects the dropped Scope's Undo in the notice stack, over an unscoped
 * grid. */
async function expectScopeUndo(page: Page) {
  await expect(page.locator('[data-item-id="Daily one"]')).toBeVisible();
  await expect(page.locator('[data-item-id="Wire one"]')).toBeVisible();
  await expect(undoToast(page)).toHaveText(/^Showing all feeds\s*Undo/);
}

test.describe("a dropped Scope's Undo", () => {
  test("Esc drops a Tag Scope, and u brings it back to the header, the grid and the profile", async ({
    page,
  }) => {
    const stub = await openGrid(page, 1280, { tag_pref: "tech" });
    await expect(page.locator('[data-item-id="Daily one"]')).toHaveCount(0);
    await page.keyboard.press("Escape");
    await expectScopeUndo(page);
    await expect.poll(() => stub.patches).toEqual([{ tag_pref: "" }]);

    await page.keyboard.press("u");
    await expect(scopeChip(page, "#tech")).toBeVisible();
    await expect(page.locator('[data-item-id="Wire one"]')).toBeVisible();
    await expect(page.locator('[data-item-id="Daily one"]')).toHaveCount(0);
    await expect(undoToast(page)).toHaveCount(0);
    await expect
      .poll(() => stub.patches)
      .toEqual([{ tag_pref: "" }, { tag_pref: "tech" }]);
    expect(stub.itemRequests.at(-1)?.searchParams.get("tag")).toBe("tech");
  });

  test("the chip's × drops a Feed Scope, and Undo brings it back", async ({
    page,
  }) => {
    const stub = await openGrid(page, 1280, { feed_pref: "wire" });
    await page
      .locator(".app-header")
      .getByRole("button", { name: "Show all feeds" })
      .click();
    await expectScopeUndo(page);
    await expect.poll(() => stub.patches).toEqual([{ feed_pref: "" }]);

    await undoButton(page).click();
    await expect(scopeChip(page, "Wire")).toBeVisible();
    await expect(page.locator('[data-item-id="Daily one"]')).toHaveCount(0);
    await expect
      .poll(() => stub.patches)
      .toEqual([{ feed_pref: "" }, { feed_pref: "wire" }]);
    expect(stub.itemRequests.at(-1)?.searchParams.get("feed")).toBe("wire");
  });

  for (const width of [1280, 390]) {
    test(`at ${width}px, the picker drops a Scope, and Undo by key brings it back with focus on the chip`, async ({
      page,
    }) => {
      const stub = await openGrid(page, width, { tag_pref: "tech" });
      await scopeChip(page, "#tech").focus();
      await page.keyboard.press("Enter");
      // Backspace in the empty field drops the Scope.
      await page.keyboard.press("Backspace");
      await expectScopeUndo(page);

      await undoButton(page).focus();
      await page.keyboard.press("Enter");
      await expect(scopeChip(page, "#tech")).toBeFocused();
      await expect(page.locator('[data-item-id="Daily one"]')).toHaveCount(0);
      await expect
        .poll(() => stub.patches)
        .toEqual([{ tag_pref: "" }, { tag_pref: "tech" }]);
    });
  }

  test("a Window change after the drop ends it", async ({ page }) => {
    await openGrid(page, 1280, { tag_pref: "tech" });
    await page.keyboard.press("Escape");
    await expectScopeUndo(page);
    await page
      .getByRole("radiogroup", { name: "Window" })
      .getByRole("radio", { name: "Today" })
      .click();
    await expect(undoToast(page)).toHaveCount(0);
    await page.keyboard.press("u");
    await expect(scopeChip(page, "#tech")).toHaveCount(0);
  });

  test("a move from one Scope to another shows none", async ({ page }) => {
    const stub = await openGrid(page, 1280, { tag_pref: "tech" });
    await page.keyboard.press("#");
    await page
      .getByRole("combobox", { name: "Scope to a tag or feed" })
      .fill("design");
    await page.keyboard.press("Enter");
    await expect(scopeChip(page, "#design")).toBeVisible();
    await expect(page.locator('[data-item-id="Daily one"]')).toBeVisible();
    await expect.poll(() => stub.patches).toEqual([{ tag_pref: "design" }]);
    await expect(undoToast(page)).toHaveCount(0);
  });

  test("a Scope that lapses because its Tag has gone shows none", async ({
    page,
  }) => {
    const stub = await openGrid(page, 1280, { tag_pref: "retired" });
    await expect(page.locator(".scope-cell")).toContainText("All");
    await expect.poll(() => stub.patches).toEqual([{ tag_pref: "" }]);
    await expect(page.locator('[data-item-id="Wire one"]')).toBeVisible();
    await expect(undoToast(page)).toHaveCount(0);
  });

  test("it replaces a Clear's Undo, and a later Clear replaces it", async ({
    page,
  }) => {
    await openGrid(page, 1280, { tag_pref: "tech" });
    const clear = page.getByRole("button", {
      name: /^(Mark the rest read & clear|Clear grid)$/,
    });
    await clear.click();
    await expect(undoToast(page)).toHaveText(/grid cleared|Grid cleared/i);
    // The drop takes the one Undo, so the Clear is final.
    await page.keyboard.press("Escape");
    await expectScopeUndo(page);

    await clear.click();
    await expect(undoToast(page)).toHaveText(/grid cleared|Grid cleared/i);
    await undoButton(page).click();
    // Undo undid the Clear, not the drop.
    await expect(page.locator('[data-item-id="Daily one"]')).toBeVisible();
    await expect(scopeChip(page, "#tech")).toHaveCount(0);
    await expect(undoToast(page)).toHaveCount(0);
  });

  test("an Unkeep replaces it in the Archive", async ({ page }) => {
    await openGrid(page, 1280, { tag_pref: "tech" });
    await page.keyboard.press("g");
    await page.keyboard.press("r");
    const cell = page.locator('[data-item-id="Wire kept"]');
    await expect(cell).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(undoToast(page)).toHaveText(/^Showing all feeds\s*Undo/);
    await expect(scopeChip(page, "#tech")).toHaveCount(0);

    await cell.hover();
    await cell
      .getByRole("button", { name: "Kept (f to unkeep)", exact: true })
      .click();
    await expect(undoToast(page).locator("> span")).toHaveText("Unkept");
    await undoButton(page).click();
    // Undo undid the Unkeep, not the drop, and the drop's Undo is gone.
    await expect(
      cell.getByRole("button", { name: "Kept (f to unkeep)", exact: true }),
    ).toHaveAttribute("aria-pressed", "true");
    await expect(undoToast(page)).toHaveCount(0);
    await expect(scopeChip(page, "#tech")).toHaveCount(0);
  });
});
