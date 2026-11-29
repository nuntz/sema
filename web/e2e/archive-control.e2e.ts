import { compactHeaderMaxWidth, smallPhoneMaxWidth } from "../src/viewport";
import { box, scopeNameFit, stubGridAPI } from "./grid-header";
import { expect, type Locator, type Page, test } from "./test";

// In the Archive, the header names it: a bone "Archive" control with a × takes
// the slot the live-only controls use, the order and Window segments on a
// desktop and the filter summary on a phone (#104).

const longFeedTitle = "The Weekly Architecture Review of Long Essays";
const longTag = "architecture";
// Bone (#e8e6e1) stays bone on the dark header in both themes (DESIGN.md).
const bone = "rgb(232, 230, 225)";

const feeds = [
  {
    feed_id: "review",
    title: longFeedTitle,
    url: "https://example.com/feed",
    connector: "rss",
    tags: [longTag],
  },
  {
    feed_id: "other",
    title: "Other",
    url: "https://example.org/feed",
    connector: "rss",
    tags: ["misc"],
  },
];

const item = (id: string, feedID: string, kept: boolean) => ({
  item_id: id,
  feed_id: feedID,
  feed_title: feedID === "review" ? longFeedTitle : "Other",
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
  signal: kept ? 1 : 0,
  hearted: kept,
  ...(kept ? { archived: true, hearted_ts: "2026-09-02T12:00:00Z" } : {}),
});

/** Opens the live grid, remembering `profile`'s Scope, and records the URL of
 * every grid and Archive request. */
async function openGrid(
  page: Page,
  profile: { tag_pref?: string; feed_pref?: string } = {},
) {
  const requests: URL[] = [];
  await stubGridAPI(page, {
    profile: { ...profile, heart_count: 1 },
    feeds: () => feeds,
    counts: () => ({
      review: { all: 1200, unread: 124 },
      other: { all: 34, unread: 30 },
    }),
    items: (url) => {
      requests.push(url);
      return [item("Live one", "review", false)];
    },
    archive: (url) => {
      requests.push(url);
      return [item("Kept one", "review", true)];
    },
  });
  await page.goto("/");
  await expect(page.locator('[data-item-id="Live one"]')).toBeVisible();
  return requests;
}

async function goToArchive(page: Page) {
  await page.keyboard.press("g");
  await page.keyboard.press("r");
  await expect(page.locator('[data-item-id="Kept one"]')).toBeVisible();
}

const archiveControl = (page: Page) =>
  page.locator(".app-header").getByRole("group", { name: "Archive" });
const leaveArchive = (page: Page) =>
  page
    .locator(".app-header")
    .getByRole("button", { name: "Leave the Archive", exact: true });

test.use({ timezoneId: "America/Vancouver" });

test.describe("the Archive control", () => {
  for (const width of [390, 1280]) {
    test(`names the Archive in the live-only controls' slot at ${width}px`, async ({
      page,
    }) => {
      await page.setViewportSize({ width, height: 844 });
      await openGrid(page);
      const header = page.locator(".app-header");
      const search = header.getByRole("button", {
        name: "Search",
        exact: true,
      });
      const compact = width < compactHeaderMaxWidth;
      // The live grid's slot: the filter summary before Search on a phone,
      // the order segments after the mark on a desktop.
      const slot = compact
        ? header.getByRole("button", { name: /^Filter: / })
        : header.getByRole("radiogroup", { name: "Item order" });
      await expect(slot).toBeVisible();
      // The header lays out from CSS alone, with no observer, so once its
      // fonts have swapped in, the live header's boxes are final.
      await page.evaluate(async () => {
        await document.fonts.ready;
      });
      // biome-ignore lint/plugin: read after document.fonts.ready, which settles the CSS-only header.
      const live = await box(slot);
      // biome-ignore lint/plugin: read after document.fonts.ready, as above.
      const liveSearch = await box(search);
      await expect(archiveControl(page)).toHaveCount(0);

      await goToArchive(page);
      const control = archiveControl(page);
      await expect(control).toBeVisible();
      await expect(control.getByText("Archive", { exact: true })).toBeVisible();
      await expect
        .poll(() =>
          control
            .getByText("Archive", { exact: true })
            .evaluate((label) => label.scrollWidth <= label.clientWidth),
        )
        .toBe(true);
      await expect(slot).toHaveCount(0);
      await expect
        .poll(async () => {
          const archive = await box(control);
          const centred =
            Math.abs(
              archive.y + archive.height / 2 - (live.y + live.height / 2),
            ) < 0.5;
          if (!compact)
            return { centred, inSlot: Math.abs(archive.x - live.x) < 0.5 };
          const [trigger, archiveSearch] = await Promise.all([
            box(header.locator(".tag-trigger")),
            box(search),
          ]);
          // Between the Scope trigger and Search, ending where Search's
          // button starts, as the summary did.
          const gap = archiveSearch.x - (archive.x + archive.width);
          return {
            centred,
            afterTrigger: archive.x > trigger.x + trigger.width,
            endsAtSearch: gap >= -0.5 && gap < 1,
            searchStays: Math.abs(archiveSearch.x - liveSearch.x) < 0.5,
          };
        })
        .toEqual(
          compact
            ? {
                centred: true,
                afterTrigger: true,
                endsAtSearch: true,
                searchStays: true,
              }
            : { centred: true, inSlot: true },
        );
    });

    test(`is bone with mono type, like the Scope chip, at ${width}px`, async ({
      page,
    }) => {
      await page.setViewportSize({ width, height: 844 });
      await openGrid(page, { tag_pref: longTag });
      const chip = page.locator(".app-header .active-tag-chip");
      await expect(chip).toHaveCSS("background-color", bone);
      await goToArchive(page);
      const control = archiveControl(page);
      await expect(control).toHaveCSS("background-color", bone);
      await expect(control).toHaveCSS(
        "color",
        await chip.evaluate((element) => getComputedStyle(element).color),
      );
      await expect(control.getByText("Archive", { exact: true })).toHaveCSS(
        "font-family",
        /IBM Plex Mono/,
      );
      await expect(control).toHaveCSS(
        "height",
        await chip.evaluate((element) => getComputedStyle(element).height),
      );
    });

    test(`its × returns to the live grid and keeps a Tag Scope at ${width}px`, async ({
      page,
    }) => {
      await page.setViewportSize({ width, height: 844 });
      const requests = await openGrid(page, { tag_pref: longTag });
      await goToArchive(page);
      expect(requests.at(-1)?.pathname).toBe("/api/archive");
      expect(requests.at(-1)?.searchParams.get("tag")).toBe(longTag);
      const close = leaveArchive(page);
      await close.focus();
      await expect(close).toBeFocused();
      await page.keyboard.press("Enter");
      await expect(page.locator('[data-item-id="Live one"]')).toBeVisible();
      await expect(archiveControl(page)).toHaveCount(0);
      expect(requests.at(-1)?.pathname).toBe("/api/items");
      expect(requests.at(-1)?.searchParams.get("tag")).toBe(longTag);
      await expect(
        page.locator(".app-header .active-tag-chip .tag-chip-name"),
      ).toHaveText(longTag);
    });
  }

  test("its × takes a tap from the Archive back to the live grid", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await openGrid(page);
    await goToArchive(page);
    await leaveArchive(page).click();
    await expect(page.locator('[data-item-id="Live one"]')).toBeVisible();
    await expect(page.getByRole("button", { name: /^Filter: / })).toBeVisible();
  });

  test("the Archive gets no Scope cell", async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    await openGrid(page, { tag_pref: longTag });
    await expect(page.locator(".scope-cell")).toBeVisible();
    await goToArchive(page);
    await expect(page.locator(".scope-cell")).toHaveCount(0);
  });

  for (const [kind, profile, name] of [
    ["Tag", { tag_pref: longTag }, longTag],
    ["long Feed", { feed_pref: "review" }, longFeedTitle],
  ] as const) {
    for (const [width, roomy] of [
      [320, false],
      [360, false],
      [390, true],
    ] as const) {
      test(`keeps 10 characters of a ${kind} Scope's name beside it at ${width}px`, async ({
        page,
      }) => {
        await page.setViewportSize({ width, height: 780 });
        await openGrid(page, profile);
        await goToArchive(page);
        await expect(
          page.locator(".active-tag-chip .tag-chip-name"),
        ).toHaveText(name);
        await expect(archiveControl(page)).toBeVisible();
        // The control's word yields before the Scope's name, down to the
        // Archive's icon and its ×; beside a 12-character Tag it shows whole
        // at 390px.
        await expect
          .poll(() => headerFit(page, width))
          .toMatchObject({
            overflow: [],
            ...(kind === "Tag" && roomy ? { labelWhole: true } : {}),
          });
        const fit = await headerFit(page, width);
        expect(fit.nameShown).toBeGreaterThanOrEqual(10);
      });
    }
  }
});

test.describe("the Archive control under a coarse pointer", () => {
  test.use({ hasTouch: true });

  for (const width of [smallPhoneMaxWidth - 1, compactHeaderMaxWidth - 1, 1280])
    test(`its × takes a 44px touch target at ${width}px`, async ({ page }) => {
      await page.setViewportSize({ width, height: 780 });
      await openGrid(page, { tag_pref: longTag });
      const search = page
        .locator(".app-header")
        .getByRole("button", { name: "Search", exact: true });
      const liveSearch = await touchTarget(search);
      await goToArchive(page);
      const close = leaveArchive(page);
      await expect(close).toBeVisible();
      await expect
        .poll(async () => upTo44(await touchTarget(close)))
        .toEqual({ across: 44, tall: 44, corners: true });
      // Search beside it keeps a 44px run across, and the height it has on
      // the live grid.
      await expect
        .poll(async () => upTo44(await touchTarget(search)))
        .toEqual({ ...upTo44(liveSearch), across: 44 });
    });
});

/** A touch target's runs, capped at the 44px a finger needs. */
const upTo44 = (target: {
  across: number;
  tall: number;
  corners: boolean;
}) => ({
  across: Math.min(target.across, 44),
  tall: Math.min(target.tall, 44),
  corners: target.corners,
});

/** The runs of whole pixels through `control`'s centre, across and down,
 * where a tap lands on it, and whether the corners they span land on it too. */
function touchTarget(control: Locator) {
  return control.evaluate((element) => {
    const box = element.getBoundingClientRect();
    const x = Math.floor(box.left + box.width / 2);
    const y = Math.floor(box.top + box.height / 2);
    const lands = (px: number, py: number) => {
      const hit = document.elementFromPoint(px, py);
      return Boolean(hit && element.contains(hit));
    };
    const reach = (dx: number, dy: number) => {
      let step = 0;
      while (step < 60 && lands(x + dx * (step + 1), y + dy * (step + 1)))
        step += 1;
      return step;
    };
    if (!lands(x, y)) return { across: 0, tall: 0, corners: false };
    const [left, right, up, down] = [
      reach(-1, 0),
      reach(1, 0),
      reach(0, -1),
      reach(0, 1),
    ];
    const corners = [
      [x - left, y - up],
      [x + right, y - up],
      [x - left, y + down],
      [x + right, y + down],
    ].every(([px, py]) => lands(px, py));
    return { across: left + right + 1, tall: up + down + 1, corners };
  });
}

// How many characters of the Scope's name show beside the Archive control,
// whether the control's label shows whole, and what leaves the header row.
async function headerFit(page: Page, width: number) {
  const fit = await scopeNameFit(page, width);
  const labelWhole = await archiveControl(page)
    .getByText("Archive", { exact: true })
    .evaluate((label) => label.scrollWidth <= label.clientWidth);
  return { ...fit, labelWhole };
}
