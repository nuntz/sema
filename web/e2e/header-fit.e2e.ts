import {
  compactHeaderMaxWidth,
  phoneViewportMaxWidth,
  smallPhoneMaxWidth,
  wideReaderMinWidth,
} from "../src/viewport";
import { animationsFinished } from "./animations";
import {
  type GridAPI,
  itemCounts,
  scopeNameFit,
  stubGridAPI,
  touchTargets,
} from "./grid-header";
import { expect, type Locator, type Page, test } from "./test";

// The desktop grid header gives up space in a fixed order until every control
// fits (#192): while Search is open the order, Window and Unread controls
// leave, then the Scope's name shrinks to 10 characters, then the theme
// toggle, Archive and Feeds & settings move into More.

const feedTitle = "The Verge — Technology";
const longTag = "infrastructure-and-observability";

const feeds = [
  {
    feed_id: "verge",
    title: feedTitle,
    url: "https://example.com/feed",
    connector: "rss",
    tags: [longTag],
    item_count: 120,
  },
  {
    feed_id: "other",
    title: "Other",
    url: "https://example.org/feed",
    connector: "rss",
    tags: [longTag],
    item_count: 4,
  },
];

const item = (id: string, feedID: string) => ({
  item_id: id,
  feed_id: feedID,
  feed_title: feedID === "verge" ? feedTitle : "Other",
  connector: "rss",
  url: `https://example.com/${id}`,
  title: id,
  summary: `Summary of ${id}`,
  summary_source: "feed",
  published_ts: "2026-09-01T12:00:00Z",
  fetched_ts: "2026-09-07T08:00:00Z",
  has_body: false,
  extract_quality: 0.8,
  score: 0.5,
  size: "M",
  read: false,
  signal: 0,
  hearted: false,
});

const scopes = {
  "a Feed Scope": { feed_pref: "verge" },
  "a Tag Scope": { tag_pref: longTag },
  "no Scope": {},
} as const;

async function openGrid(
  page: Page,
  profile: (typeof scopes)[keyof typeof scopes],
  answer?: GridAPI["answer"],
) {
  await stubGridAPI(page, {
    profile,
    feeds: () => feeds,
    counts: () => itemCounts(feeds),
    items: () => [item("Verge one", "verge"), item("Other one", "other")],
    archive: () => [item("Kept one", "verge")],
    answer,
  });
  await page.goto("/");
  await expect(page.locator(".grid-scroll")).toBeVisible();
}

/** Where the header's controls sit: those reaching past the viewport, how far
 * the header has scrolled, and where the brand starts. */
function headerRow(page: Page, width: number) {
  return page.locator(".app-header").evaluate(async (header, width) => {
    await document.fonts.ready;
    const outside = [
      ...header.querySelectorAll<HTMLElement>("button, input, [role=switch]"),
    ]
      .filter((control) => {
        const box = control.getBoundingClientRect();
        return (
          box.width > 0 &&
          getComputedStyle(control).visibility !== "hidden" &&
          (box.left < -0.5 || box.right > width + 0.5)
        );
      })
      .map(
        (control) => control.getAttribute("aria-label") || control.textContent,
      );
    const brand = header.querySelector(".app-header__brand");
    return {
      outside,
      scrolled: header.scrollLeft,
      brandLeft: brand?.getBoundingClientRect().left,
    };
  }, width);
}

const settled = { outside: [], scrolled: 0, brandLeft: 20 };

for (const width of [
  compactHeaderMaxWidth,
  compactHeaderMaxWidth + 40,
  compactHeaderMaxWidth + 100,
  compactHeaderMaxWidth + 240,
]) {
  for (const [name, profile] of Object.entries(scopes)) {
    test(`every control stays on screen with ${name}, Search closed and open, at ${width}px`, async ({
      page,
    }) => {
      await page.setViewportSize({ width, height: 800 });
      await openGrid(page, profile);
      const header = page.locator(".app-header");
      const scoped = name !== "no Scope";
      if (scoped)
        await expect(
          header.getByRole("button", { name: "Show all feeds" }),
        ).toBeVisible();
      await expect.poll(() => headerRow(page, width)).toEqual(settled);
      if (scoped)
        await expect
          .poll(async () => (await scopeNameFit(page, width)).nameShown)
          .toBeGreaterThanOrEqual(10);

      await header.getByRole("button", { name: "Search", exact: true }).click();
      await expect(
        header.getByRole("searchbox", { name: "Search live and Kept Items" }),
      ).toBeFocused();
      // Read the row once the field has opened, not on its way there.
      await animationsFinished(header.locator(".search-slot"));
      await expect.poll(() => headerRow(page, width)).toEqual(settled);
      if (scoped)
        await expect
          .poll(async () => (await scopeNameFit(page, width)).nameShown)
          .toBeGreaterThanOrEqual(10);
    });
  }
}

// In the Archive the segments' slot holds the Archive control, which the fit
// counts as fixed: an open Search takes no step that hides it.
for (const name of ["a Feed Scope", "a Tag Scope"] as const) {
  test(`the Archive control stays in the row with ${name} while Search is open at ${compactHeaderMaxWidth}px`, async ({
    page,
  }) => {
    const width = compactHeaderMaxWidth;
    await page.setViewportSize({ width, height: 800 });
    await openGrid(page, scopes[name]);
    await page.keyboard.press("Shift+A");
    const header = page.locator(".app-header");
    const leave = header.getByRole("button", { name: "Leave the Archive" });
    await expect(leave).toBeVisible();

    await header.getByRole("button", { name: "Search", exact: true }).click();
    await expect(
      header.getByRole("searchbox", { name: "Search live and Kept Items" }),
    ).toBeFocused();
    await animationsFinished(header.locator(".search-slot"));
    await expect.poll(() => headerRow(page, width)).toEqual(settled);
    await expect(header.locator(".archive-chip")).toBeVisible();
    await expect(leave).toBeVisible();
  });
}

// Leave the Archive by key with Search open from 860px renders the segments
// into their slot, and the fit, which counts them only outside the Archive,
// takes them out of the row again: focus settles once the fit has, on the
// Scope control, which never leaves the row (#193).
test(`Leave the Archive by key with Search open at ${compactHeaderMaxWidth}px settles focus on the Scope control once the segments leave`, async ({
  page,
}) => {
  await page.setViewportSize({ width: compactHeaderMaxWidth, height: 800 });
  await openGrid(page, scopes["a Tag Scope"], async (_request, url, route) => {
    if (url.pathname !== "/api/search") return false;
    await route.fulfill({
      json: {
        matches: { window: [], archive: [] },
        related: { window: [], archive: [] },
        semantic_available: true,
      },
    });
    return true;
  });
  await page.keyboard.press("Shift+A");
  const header = page.locator(".app-header");
  const leave = header.getByRole("button", { name: "Leave the Archive" });
  await expect(leave).toBeVisible();
  await header.getByRole("button", { name: "Search", exact: true }).click();
  const field = header.getByRole("searchbox", {
    name: "Search live and Kept Items",
  });
  await field.fill("rust");
  await animationsFinished(header.locator(".search-slot"));

  await leave.focus();
  await page.keyboard.press("Enter");
  await expect(leave).toHaveCount(0);
  await expect(header).toHaveAttribute("data-fit", /\bsegments\b/);
  await expect(
    header.getByRole("button", { name: new RegExp(`^Scope to #${longTag}`) }),
  ).toBeFocused();
});

test("the Scope's name takes the free room in a wide header", async ({
  page,
}) => {
  const width = wideReaderMinWidth + 80;
  await page.setViewportSize({ width, height: 800 });
  await openGrid(page, scopes["a Feed Scope"]);
  await expect(page.locator(".active-tag-chip .tag-chip-name")).toHaveText(
    feedTitle,
  );
  await expect
    .poll(async () => (await scopeNameFit(page, width)).nameShown)
    .toBe([...feedTitle].length);
});

const moveable = {
  theme: /^Theme: /,
  archive: "Archive",
  settings: "Feeds & settings",
} as const;

/** Which of the theme toggle, Archive and Feeds & settings the header row
 * shows, and which rows the More menu lists, with their keys and heights. */
async function moreState(page: Page) {
  const header = page.locator(".app-header");
  const inRow: string[] = [];
  for (const [name, label] of Object.entries(moveable))
    if (
      await header
        .getByRole("button", { name: label, exact: true })
        .and(header.locator(".header-icon-button"))
        .isVisible()
    )
      inRow.push(name);
  return {
    inRow,
    more: await header.getByRole("button", { name: "More" }).isVisible(),
  };
}

function menuRows(page: Page) {
  return page.getByRole("menu", { name: "More options" }).evaluate((menu) =>
    [...menu.querySelectorAll<HTMLElement>("[role^=menuitem]")].map((row) => {
      const keys = row.querySelector("kbd");
      return {
        name: row.getAttribute("aria-label")?.split(" — ")[0],
        keys: keys?.getClientRects().length ? keys.textContent : null,
        height: row.getBoundingClientRect().height,
      };
    }),
  );
}

for (const touch of [false, true]) {
  test.describe(`More${touch ? " under a coarse pointer" : ""}`, () => {
    test.use({ hasTouch: touch });

    test("is absent until something moves into it, then lists what moved", async ({
      page,
    }) => {
      const wide = wideReaderMinWidth + 80;
      await page.setViewportSize({ width: wide, height: 800 });
      await openGrid(page, scopes["a Feed Scope"]);
      const header = page.locator(".app-header");
      await expect
        .poll(() => moreState(page))
        .toEqual({ inRow: ["theme", "archive", "settings"], more: false });

      await page.setViewportSize({ width: compactHeaderMaxWidth, height: 800 });
      await expect
        .poll(() => moreState(page))
        .toEqual({ inRow: [], more: true });
      await header.getByRole("button", { name: "More" }).click();
      const height = touch ? 44 : 32;
      await expect
        .poll(() => menuRows(page))
        .toEqual([
          { name: "Theme: system", keys: null, height },
          { name: "Archive", keys: touch ? null : "g → r · Shift+A", height },
          { name: "Feeds & settings", keys: touch ? null : "g → s", height },
        ]);
      // A menu under its button: Escape closes it and returns to More.
      await expect(
        page.getByRole("menuitem", { name: /^Theme: / }),
      ).toBeFocused();
      await page.keyboard.press("Escape");
      await expect(
        page.getByRole("menu", { name: "More options" }),
      ).toHaveCount(0);
      await expect(header.getByRole("button", { name: "More" })).toBeFocused();
    });
  });
}

/** Opens More by key and chooses Archive in its menu by key. */
async function enterArchiveFromMore(page: Page) {
  const header = page.locator(".app-header");
  await header.getByRole("button", { name: "More" }).focus();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("menuitem", { name: /^Theme: / })).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await expect(
    page.getByRole("menuitemcheckbox", { name: "Archive" }),
  ).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page.locator('[data-item-id="Kept one"]')).toBeVisible();
}

// The menu goes with its choice, so a choice by key hands focus back to More,
// as Escape does, or to the Archive control once the Archive's row leaves
// More empty, rather than to the page (#193).
test("the Archive chosen in More by key leaves focus on the Archive control once More empties", async ({
  page,
}) => {
  await page.setViewportSize({ width: compactHeaderMaxWidth, height: 800 });
  await openGrid(page, scopes["a Feed Scope"]);
  const header = page.locator(".app-header");
  await expect.poll(() => moreState(page)).toEqual({ inRow: [], more: true });

  await enterArchiveFromMore(page);
  // The Archive's row fits whole at this width, so More has gone.
  await expect
    .poll(() => moreState(page))
    .toEqual({ inRow: ["theme", "archive", "settings"], more: false });
  await expect(
    header.getByRole("button", { name: "Archive", exact: true }),
  ).toBeFocused();
});

// Focus the user moves while the Archive reloads stays where they put it.
test("a slow Archive chosen in More by key settles focus once, before its reload", async ({
  page,
}) => {
  await page.setViewportSize({ width: compactHeaderMaxWidth, height: 800 });
  let release = () => {};
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  let archiveAsked = false;
  await openGrid(page, scopes["a Feed Scope"], async (_request, url, route) => {
    if (url.pathname !== "/api/archive") return false;
    archiveAsked = true;
    await held;
    await route.fulfill({
      json: { items: [item("Kept one", "verge")], next_cursor: "" },
    });
    return true;
  });
  const header = page.locator(".app-header");
  await expect.poll(() => moreState(page)).toEqual({ inRow: [], more: true });
  await header.getByRole("button", { name: "More" }).focus();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("menuitem", { name: /^Theme: / })).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await expect(
    page.getByRole("menuitemcheckbox", { name: "Archive" }),
  ).toBeFocused();
  await page.keyboard.press("Enter");
  await expect.poll(() => archiveAsked).toBe(true);
  const archive = header.getByRole("button", { name: "Archive", exact: true });
  await expect(archive).toBeFocused();

  await page.keyboard.press("Tab");
  const moved = await page.evaluate(() =>
    document.activeElement?.getAttribute("aria-label"),
  );
  expect(moved).toBeTruthy();
  release();
  await expect(page.locator('[data-item-id="Kept one"]')).toBeVisible();
  await expect(
    page.locator(".app-header").getByRole("button", {
      name: moved ?? "",
      exact: true,
    }),
  ).toBeFocused();
  await expect(archive).not.toBeFocused();
});

// Keyboard help opened over More owns the keyboard: Escape and Tab reach it,
// not the menu underneath.
for (const key of ["Escape", "Tab"] as const) {
  test(`${key} in keyboard help opened over More goes to help, not More`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: compactHeaderMaxWidth, height: 800 });
    await openGrid(page, scopes["a Feed Scope"]);
    await expect.poll(() => moreState(page)).toEqual({ inRow: [], more: true });
    await page
      .locator(".app-header")
      .getByRole("button", { name: "More" })
      .focus();
    await page.keyboard.press("Enter");
    const menu = page.getByRole("menu", { name: "More options" });
    await expect(
      page.getByRole("menuitem", { name: /^Theme: / }),
    ).toBeFocused();
    await page.keyboard.press("?");
    const help = page.getByRole("dialog", { name: "Keyboard" });
    await expect(help).toBeVisible();
    await page.keyboard.press(key);
    await expect(menu).toBeVisible();
    if (key === "Escape") {
      await expect(help).toHaveCount(0);
      // With help closed, More has the keys back.
      await page.keyboard.press("Escape");
      await expect(menu).toHaveCount(0);
      await expect(
        page.locator(".app-header").getByRole("button", { name: "More" }),
      ).toBeFocused();
    } else {
      await expect(help).toBeVisible();
      await expect
        .poll(() =>
          help.evaluate((dialog) => dialog.contains(document.activeElement)),
        )
        .toBe(true);
    }
  });
}

test("the shortcuts of what moved into More keep working", async ({ page }) => {
  await page.setViewportSize({ width: compactHeaderMaxWidth, height: 800 });
  await openGrid(page, scopes["a Feed Scope"]);
  await expect.poll(() => moreState(page)).toEqual({ inRow: [], more: true });

  await page.keyboard.press("Shift+A");
  await expect(
    page.getByRole("button", { name: "Leave the Archive" }),
  ).toBeVisible();
  await page.keyboard.press("Shift+A");
  await expect(
    page.getByRole("switch", { name: "Unread", exact: true }),
  ).toBeVisible();
  await page.keyboard.press("g");
  await page.keyboard.press("r");
  await expect(
    page.getByRole("button", { name: "Leave the Archive" }),
  ).toBeVisible();
  await page.keyboard.press("g");
  await page.keyboard.press("s");
  await expect(page.locator(".feeds-view")).toBeVisible();
});

// The e2e config blocks Google Fonts, and no copy of IBM Plex Mono ships with
// the repo. Plex Mono sets every glyph on a 600-unit advance in a 1000-unit
// em, so a local monospace face scaled to that advance lays out mono text at
// Plex's width, rounding small glyphs to whole pixels as Plex's are on Linux:
// it stands in for IBM Plex Mono, and the spec checks that it loaded rather
// than falling back. The 0.6em advance is Plex Mono's: if DESIGN's mono face
// changes, change it here, or serve the real file once the fonts are
// self-hosted.
async function standInPlexMono(page: Page) {
  await page.addInitScript(() => {
    const local = 'local("DejaVu Sans Mono")';
    (window as { plexStandIn?: Promise<string> }).plexStandIn = (async () => {
      const probe = new FontFace("Plex probe", local);
      await probe.load();
      document.fonts.add(probe);
      const context = document.createElement("canvas").getContext("2d");
      if (!context) throw new Error("no canvas");
      context.font = '100px "Plex probe"';
      const advance = context.measureText("0").width / 100;
      // TypeScript's DOM types don't know size-adjust yet.
      const descriptors = {
        weight: "400 600",
        sizeAdjust: `${(0.6 / advance) * 100}%`,
      };
      const face = new FontFace("IBM Plex Mono", local, descriptors);
      await face.load();
      document.fonts.add(face);
      return face.status;
    })();
  });
}

test("the Search placeholder fits its field in IBM Plex Mono", async ({
  page,
}) => {
  const width = wideReaderMinWidth + 80;
  await page.setViewportSize({ width, height: 800 });
  await standInPlexMono(page);
  await openGrid(page, scopes["no Scope"]);
  await page.keyboard.press("/");
  const input = page.getByRole("searchbox", {
    name: "Search live and Kept Items",
  });
  await expect(input).toBeFocused();
  await expect
    .poll(() =>
      input.evaluate(async (field: HTMLInputElement) => {
        const face = await (window as { plexStandIn?: Promise<string> })
          .plexStandIn;
        await document.fonts.ready;
        const style = getComputedStyle(field);
        const context = document.createElement("canvas").getContext("2d");
        if (!context) throw new Error("no canvas");
        // One glyph of the stand-in is 0.6em, as in Plex Mono, measured large
        // so the grid fitting of small glyphs doesn't round it.
        context.font = `${style.fontWeight} 100px ${style.fontFamily}`;
        const advance = context.measureText("0").width / 100;
        // The placeholder as this browser sets it, small glyphs rounded.
        context.font = style.font;
        context.letterSpacing = style.letterSpacing;
        const text = context.measureText(field.placeholder).width;
        const room =
          field.clientWidth -
          Number.parseFloat(style.paddingLeft) -
          Number.parseFloat(style.paddingRight);
        return {
          face,
          advance: Math.round(advance * 1000) / 1000,
          fits: text <= room,
          overflow: Math.max(0, Math.ceil(text - room)),
        };
      }),
    )
    .toEqual({ face: "loaded", advance: 0.6, fits: true, overflow: 0 });
});

// From 431 to 859px the compact header fits by the same rule, less its first
// step: the Scope's name shrinks to 10 characters, then the theme toggle,
// Archive and Feeds & settings move into More (#196).
const compactWidths = [
  smallPhoneMaxWidth,
  smallPhoneMaxWidth + 9,
  smallPhoneMaxWidth + 49,
];

for (const touch of [false, true]) {
  test.describe(`the compact header${touch ? " under a coarse pointer" : ""}`, () => {
    test.use({ hasTouch: touch });

    for (const width of compactWidths) {
      for (const name of ["a Feed Scope", "a Tag Scope"] as const) {
        test(`keeps 10 characters of ${name}'s name, every control on screen, at ${width}px`, async ({
          page,
        }) => {
          await page.setViewportSize({ width, height: 800 });
          await openGrid(page, scopes[name]);
          await expect(
            page.locator(".app-header").getByRole("button", {
              name: "Show all feeds",
            }),
          ).toBeVisible();
          const fits = () =>
            expect
              .poll(async () => {
                const row = await headerRow(page, width);
                const fit = await scopeNameFit(page, width);
                return {
                  outside: row.outside,
                  scrolled: row.scrolled,
                  overflow: fit.overflow,
                  tenShown: fit.nameShown >= 10,
                };
              })
              .toEqual({
                outside: [],
                scrolled: 0,
                overflow: [],
                tenShown: true,
              });
          await fits();
          // The filter summary's words yield before the name.
          await page.keyboard.press("g");
          await page.keyboard.press("y");
          await expect(
            page.getByRole("button", { name: /^Filter: / }),
          ).toContainText("Yesterday");
          await fits();
        });
      }
    }
  });
}

/** Whether the Archive control reads as the Archive: its icon and its ×
 * whole inside it and inside the `width` viewport. Its word yields before
 * the Scope's name (#104), so it may be gone. */
function archiveControlShown(page: Page, width: number) {
  return page.locator(".app-header .archive-chip").evaluate((chip, width) => {
    const own = chip.getBoundingClientRect();
    const whole = (element: Element | null) => {
      const box = element?.getBoundingClientRect();
      return Boolean(
        box &&
          box.width > 0 &&
          box.left >= Math.max(own.left, 0) - 0.5 &&
          box.right <= Math.min(own.right, width) + 0.5,
      );
    };
    return {
      icon: whole(chip.querySelector(":scope > .icon")),
      close: whole(chip.querySelector("button")),
    };
  }, width);
}

for (const touch of [false, true]) {
  test.describe(`the compact header in the Archive${touch ? " under a coarse pointer" : ""}`, () => {
    test.use({ hasTouch: touch });

    for (const width of compactWidths) {
      for (const name of ["a Feed Scope", "a Tag Scope"] as const) {
        test(`shows the Archive control and 10 characters of ${name}'s name at ${width}px`, async ({
          page,
        }) => {
          await page.setViewportSize({ width, height: 800 });
          await openGrid(page, scopes[name]);
          await page.keyboard.press("Shift+A");
          await expect(
            page.getByRole("button", { name: "Leave the Archive" }),
          ).toBeVisible();
          await expect(page.locator('[data-item-id="Kept one"]')).toBeVisible();
          await expect
            .poll(async () => {
              const row = await headerRow(page, width);
              const fit = await scopeNameFit(page, width);
              return {
                outside: row.outside,
                scrolled: row.scrolled,
                overflow: fit.overflow,
                tenShown: fit.nameShown >= 10,
                archive: await archiveControlShown(page, width),
              };
            })
            .toEqual({
              outside: [],
              scrolled: 0,
              overflow: [],
              tenShown: true,
              archive: { icon: true, close: true },
            });
        });
      }
    }
  });
}

/** The header's visible controls, each with its box rounded to the pixel, and
 * the open Search field's ends against the brand's and the header's. */
function headerControls(page: Page) {
  return page.locator(".app-header").evaluate((header) => {
    const round = (box: DOMRect) =>
      [box.left, box.top, box.width, box.height].map(Math.round).join(",");
    const controls = [
      ...header.querySelectorAll<HTMLElement>(
        "button, input, [role=switch], .search-field",
      ),
    ]
      .filter((control) => {
        const box = control.getBoundingClientRect();
        return (
          box.width > 0 &&
          getComputedStyle(control).visibility !== "hidden" &&
          !control.matches(".search-field *")
        );
      })
      .map(
        (control) =>
          `${control.getAttribute("aria-label") || control.className} ${round(control.getBoundingClientRect())}`,
      );
    const field = header
      .querySelector(".search-field")
      ?.getBoundingClientRect();
    const brand = header
      .querySelector(":scope > .tooltip-wrap:first-child")
      ?.getBoundingClientRect();
    const style = getComputedStyle(header);
    const end =
      header.getBoundingClientRect().right -
      Number.parseFloat(style.paddingRight);
    return {
      controls,
      field:
        field && brand
          ? {
              fromBrand: Math.round(field.left - brand.right),
              toEnd: Math.round(end - field.right),
            }
          : undefined,
    };
  });
}

// From 431 to 859px an open Search takes the row after the brand, as it does
// below 431px, and closing it brings the row back as it was (#196).
for (const touch of [false, true]) {
  test.describe(`Search in the compact header${touch ? " under a coarse pointer" : ""}`, () => {
    test.use({ hasTouch: touch });

    for (const [width, archive] of [
      [smallPhoneMaxWidth, false],
      [smallPhoneMaxWidth + 49, false],
      [phoneViewportMaxWidth - 1, false],
      [phoneViewportMaxWidth, false],
      [compactHeaderMaxWidth - 1, false],
      [smallPhoneMaxWidth, true],
    ] as const) {
      test(`fills the row and gives it back on close${archive ? " in the Archive" : ""} at ${width}px`, async ({
        page,
      }) => {
        await page.setViewportSize({ width, height: 800 });
        await openGrid(page, scopes["a Tag Scope"]);
        const header = page.locator(".app-header");
        if (archive) {
          await page.keyboard.press("Shift+A");
          await expect(
            header.getByRole("button", { name: "Leave the Archive" }),
          ).toBeVisible();
        }
        await expect(
          header.getByRole("button", { name: "Show all feeds" }),
        ).toBeVisible();
        await expect.poll(() => headerRow(page, width)).toEqual(settled);
        const closed = await headerControls(page);
        expect(closed.field).toBeUndefined();

        await header
          .getByRole("button", { name: "Search", exact: true })
          .click();
        const field = header.getByRole("searchbox", {
          name: "Search live and Kept Items",
        });
        await expect(field).toBeFocused();
        await animationsFinished(header.locator(".search-slot"));
        // Only the field follows the brand, across the row to its end.
        await expect
          .poll(async () => {
            const open = await headerControls(page);
            return { count: open.controls.length, field: open.field };
          })
          .toEqual({ count: 1, field: { fromBrand: 24, toEnd: 0 } });

        await field.press("Escape");
        await expect(field).toHaveCount(0);
        await animationsFinished(header.locator(".search-slot"));
        await expect.poll(() => headerControls(page)).toEqual(closed);
      });
    }
  });
}

/** The header's state once the fit has settled after a resize: two reads a
 * quarter second apart agree, past the resize stress leg's delay. */
async function settledFit(page: Page, width: number) {
  let last = "";
  let now = "";
  await expect
    .poll(
      async () => {
        const shown = await page.locator(".app-header").evaluate((header) =>
          [
            ["theme", ".theme-toggle"],
            ["archive", ".archive-toggle"],
            ["settings", ".settings-trigger"],
            ["more", ".grid-overflow-trigger"],
          ]
            .filter(([, selector]) => {
              const control = header.querySelector(selector);
              return Boolean(control?.getClientRects().length);
            })
            .map(([name]) => name),
        );
        const fit = await scopeNameFit(page, width);
        const row = await headerRow(page, width);
        now = JSON.stringify({
          inRow: shown.filter((name) => name !== "more"),
          more: shown.includes("more"),
          nameShown: fit.nameShown,
          outside: row.outside,
        });
        const same = now === last;
        last = now;
        return same;
      },
      { intervals: [150] },
    )
    .toBe(true);
  return JSON.parse(now) as {
    inRow: string[];
    more: boolean;
    nameShown: number;
    outside: string[];
  };
}

for (const touch of [false, true]) {
  test.describe(`the compact header's More${touch ? " under a coarse pointer" : ""}`, () => {
    test.use({ hasTouch: touch });

    test("takes the theme toggle, Archive and Feeds & settings in order, each only once the name is at its floor", async ({
      page,
    }) => {
      test.slow();
      const step = 12;
      const widths: number[] = [];
      // From the phone edge, where a 32-character Tag leaves every icon in
      // the row, down to 431px.
      for (
        let width = phoneViewportMaxWidth;
        width >= smallPhoneMaxWidth;
        width -= step
      )
        widths.push(width);
      widths.push(smallPhoneMaxWidth);
      await page.setViewportSize({ width: widths[0], height: 800 });
      await openGrid(page, scopes["a Tag Scope"]);
      await expect(
        page.locator(".app-header").getByRole("button", {
          name: "Show all feeds",
        }),
      ).toBeVisible();
      const order = ["theme", "archive", "settings"];
      const errors: string[] = [];
      type Step = { width: number; moved: number; nameShown: number };
      let wider: Step | undefined;
      let first: Step | undefined;
      for (const width of widths) {
        await page.setViewportSize({ width, height: 800 });
        const state = await settledFit(page, width);
        const moved = order.length - state.inRow.length;
        // What stays in the row is what's left once the first `moved` go.
        if (state.inRow.join() !== order.slice(moved).join())
          errors.push(`${width}px: ${state.inRow.join()} in the row`);
        if (state.more !== moved > 0)
          errors.push(`${width}px: More ${state.more ? "shown" : "hidden"}`);
        if (state.outside.length)
          errors.push(`${width}px: ${state.outside.join()} off screen`);
        if (state.nameShown < 10)
          errors.push(`${width}px: ${state.nameShown} characters`);
        if (wider) {
          if (moved < wider.moved)
            errors.push(`${width}px: fewer moved than ${wider.width}px`);
          // Nothing moves while the name has room above its floor: just
          // wider, the name showed no more than its floor and a step (12px,
          // under two characters).
          if (moved > wider.moved && wider.nameShown > 12)
            errors.push(
              `${width}px: moved with ${wider.nameShown} characters at ${wider.width}px`,
            );
        }
        wider = { width, moved, nameShown: state.nameShown };
        first ??= wider;
      }
      expect(errors).toEqual([]);
      // The sweep started with nothing moved and reached every step.
      expect(first?.moved).toBe(0);
      expect(wider?.moved).toBe(3);
    });
  });
}

test.describe("the compact header's More below the phone edge", () => {
  test.use({ hasTouch: true });

  test("is the action sheet, listing what moved into it in order", async ({
    page,
  }) => {
    await page.setViewportSize({ width: smallPhoneMaxWidth, height: 800 });
    await openGrid(page, scopes["a Tag Scope"]);
    const header = page.locator(".app-header");
    await expect.poll(() => moreState(page)).toEqual({ inRow: [], more: true });
    await header.getByRole("button", { name: "More" }).tap();
    const sheet = page.getByRole("dialog", { name: "More options" });
    await expect(sheet).toBeVisible();
    await expect(
      sheet.getByRole("button").and(sheet.locator(":not([aria-label^=Close])")),
    ).toHaveText(["Theme: system", "Archive", "Feeds & settings"]);
    await sheet.getByRole("button", { name: "Archive" }).tap();
    await expect(
      header.getByRole("button", { name: "Leave the Archive" }),
    ).toBeVisible();
  });
});

// Below 431px More holds all three, as it did before the fit (#111): its
// rows keep their order, Archive first.
test.describe("the small phone's More", () => {
  test.use({ hasTouch: true });

  test("lists Archive, the theme and Feeds & settings, in that order", async ({
    page,
  }) => {
    await page.setViewportSize({ width: smallPhoneMaxWidth - 1, height: 800 });
    await openGrid(page, scopes["no Scope"]);
    await page
      .locator(".app-header")
      .getByRole("button", { name: "More" })
      .tap();
    const sheet = page.getByRole("dialog", { name: "More options" });
    await expect(sheet).toBeVisible();
    await expect(
      sheet.getByRole("button").and(sheet.locator(":not([aria-label^=Close])")),
    ).toHaveText(["Archive", "Theme: system", "Feeds & settings"]);
  });
});

/** Sets the root font size to 200% before the app renders, as a reader's
 * large text setting does. */
async function doubleTextSize(page: Page) {
  await page.addInitScript(() => {
    const sheet = new CSSStyleSheet();
    sheet.replaceSync("html { font-size: 200%; }");
    document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet];
  });
}

/** At large text: whether the wordmark ends before the first control after
 * the brand slot, and which visible header controls run past the viewport,
 * leave the header's height, or spill out of their own box (a Tooltip
 * aside). */
function largeTextRow(page: Page, width: number) {
  return page.locator(".app-header").evaluate(async (header, width) => {
    await document.fonts.ready;
    const slot = header.querySelector(":scope > .tooltip-wrap:first-child");
    const wordmark = slot?.querySelector(".app-header__brand > span");
    if (!slot || !wordmark) throw new Error("missing the wordmark");
    const shows = (element: Element) => {
      const box = element.getBoundingClientRect();
      return (
        box.width > 0 &&
        box.height > 0 &&
        getComputedStyle(element).visibility !== "hidden"
      );
    };
    const controls = [
      ...header.querySelectorAll("button, input, [role=switch]"),
    ].filter((control) => !slot.contains(control) && shows(control));
    const rows = header.getBoundingClientRect();
    const name = (control: Element) =>
      control.getAttribute("aria-label") || control.textContent?.trim();
    const outside: string[] = [];
    const spills: string[] = [];
    for (const control of controls) {
      const box = control.getBoundingClientRect();
      if (box.left < -0.5 || box.right > width + 0.5)
        outside.push(`${name(control)} | viewport`);
      if (box.top < rows.top - 0.5 || box.bottom > rows.bottom + 0.5)
        outside.push(`${name(control)} | header`);
      const spilt = [...control.querySelectorAll("*")].some((part) => {
        if (part.closest(".tooltip-bubble") || !shows(part)) return false;
        const own = part.getBoundingClientRect();
        return (
          own.left < box.left - 0.5 ||
          own.right > box.right + 0.5 ||
          own.top < box.top - 0.5 ||
          own.bottom > box.bottom + 0.5
        );
      });
      if (spilt) spills.push(`${name(control)}`);
    }
    const next = Math.min(
      ...controls.map((control) => control.getBoundingClientRect().left),
    );
    return {
      wordmarkClear: wordmark.getBoundingClientRect().right < next,
      outside,
      spills,
    };
  }, width);
}

const holds = { wordmarkClear: true, outside: [], spills: [] };

// At 200% text the header holds: the wordmark keeps its drawn size, so it
// never covers the order segments, and the fit makes room for the larger
// chrome type, so every control stays on screen (#198).
for (const [name, profile] of Object.entries(scopes)) {
  test(`at 200% text at 1280px with ${name}, the wordmark clears the segments and every control stays in the header`, async ({
    page,
  }) => {
    const width = 1280;
    await page.setViewportSize({ width, height: 800 });
    await doubleTextSize(page);
    await openGrid(page, profile);
    const header = page.locator(".app-header");
    await expect
      .poll(() =>
        page.evaluate(
          () => getComputedStyle(document.documentElement).fontSize,
        ),
      )
      .toBe("32px");
    if (name !== "no Scope")
      await expect(
        header.getByRole("button", { name: "Show all feeds" }),
      ).toBeVisible();
    await expect.poll(() => largeTextRow(page, width)).toEqual(holds);

    await header.getByRole("button", { name: "Search", exact: true }).click();
    await animationsFinished(header.locator(".search-slot"));
    await expect.poll(() => largeTextRow(page, width)).toEqual(holds);
  });
}

/** Whether each visible header control's touch target is finger-sized. */
async function headerTargets(page: Page) {
  const header = page.locator(".app-header");
  const controls: Record<string, Locator> = {};
  for (const control of await header
    .locator("button, input, [role=switch]")
    .all())
    if (await control.isVisible())
      controls[
        (await control.getAttribute("aria-label")) ??
          (await control.textContent()) ??
          ""
      ] = control;
  const targets = await touchTargets(controls);
  return Object.fromEntries(
    Object.entries(targets).map(([name, { target }]) => [name, target]),
  );
}

test.describe("the phone header at 200% text under a coarse pointer", () => {
  test.use({ hasTouch: true });

  for (const [name, profile] of Object.entries(scopes)) {
    test(`keeps every control on screen with a 44px target with ${name} at 390px`, async ({
      page,
    }) => {
      const width = 390;
      await page.setViewportSize({ width, height: 844 });
      await doubleTextSize(page);
      await openGrid(page, profile);
      const header = page.locator(".app-header");
      await expect(
        header.getByRole("button", { name: "Search", exact: true }),
      ).toBeVisible();
      if (name !== "no Scope")
        await expect(
          header.getByRole("button", { name: "Show all feeds" }),
        ).toBeVisible();
      await expect.poll(() => largeTextRow(page, width)).toEqual(holds);
      await expect
        .poll(async () => {
          const targets = await headerTargets(page);
          return Object.keys(targets).length
            ? Object.entries(targets).filter(
                ([, target]) => target !== "finger-sized",
              )
            : ["no controls"];
        })
        .toEqual([]);
    });
  }
});
