import { textContrast } from "./contrast";
import { itemCounts, type Profile, stubGridAPI } from "./grid-header";
import { expect, type Locator, type Page, test } from "./test";

// Header polish (#197): the locked order, the segments' Tooltips, the Scope
// trigger's glyph, the empty picker's copy and the press state under touch.

const feed = (id: string, title: string, tags: string[], muted = false) => ({
  feed_id: id,
  title,
  url: `https://example.com/${id}/feed`,
  connector: "rss",
  tags,
  muted,
  status: "ok",
  item_count: 1,
});

const twoFeeds = [
  feed("daily", "Daily", ["design"]),
  feed("wire", "Wire", ["tech"]),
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

/** Opens the live grid at `width` over `feeds`, remembering `profile`. */
async function openGrid(
  page: Page,
  width: number,
  {
    profile = {},
    feeds = twoFeeds,
  }: { profile?: Profile; feeds?: unknown[] } = {},
) {
  const listed = feeds as ReturnType<typeof feed>[];
  await stubGridAPI(page, {
    profile,
    feeds: () => listed,
    counts: () => itemCounts(listed),
    items: (url) => {
      const scoped = url.searchParams.get("feed");
      return listed
        .filter((one) => !one.muted && (!scoped || one.feed_id === scoped))
        .map((one) => item(`${one.title} one`, one.feed_id));
    },
  });
  await page.setViewportSize({ width, height: 800 });
  await page.goto("/");
  await expect(page.locator(".app-header")).toBeVisible();
}

const radio = (page: Page, name: string) =>
  page.getByRole("radio", { name, exact: true });

/** A segment's label: its first child, before any Tooltip it draws. */
const label = (segment: Locator) => segment.locator(":scope > span").first();

/** What a segment looks like: its label's contrast on the header, every
 * opacity applied, and the fill its active look paints behind it. */
const segmentLook = async (segment: Locator) => ({
  contrast: Math.round((await textContrast(label(segment))) * 100) / 100,
  fill: await segment.evaluate(
    (element) => getComputedStyle(element, "::before").backgroundColor,
  ),
});

const lockReason = "Latest only while scoped to a Feed";

test.describe("a Feed Scope's locked order at 1280px", () => {
  test("keeps Latest's active look and dims only Front Page", async ({
    page,
  }) => {
    await openGrid(page, 1280, { profile: { order_pref: "chrono" } });
    const latest = radio(page, "Latest");
    await expect(latest).toBeChecked();
    const frontPage = radio(page, "Front Page");
    const active = await segmentLook(latest);
    const open = await textContrast(label(frontPage));

    await page.keyboard.press("#");
    await page.getByRole("option", { name: /^Daily/ }).click();
    await expect(frontPage).toBeDisabled();
    await expect(latest).toBeChecked();
    await expect.poll(() => segmentLook(latest)).toEqual(active);
    await expect
      .poll(async () => (await textContrast(label(frontPage))) / open)
      .toBeLessThan(0.6);
  });

  test("names the lock on Front Page's Tooltip and description", async ({
    page,
  }) => {
    await openGrid(page, 1280, { profile: { feed_pref: "daily" } });
    const frontPage = radio(page, "Front Page");
    await expect(frontPage).toBeDisabled();
    await expect(frontPage).toHaveAccessibleDescription(lockReason);
    await frontPage.hover();
    const tooltip = frontPage.locator(".tooltip-bubble");
    await expect(tooltip).toBeVisible();
    await expect(tooltip).toHaveText(lockReason);
  });
});

test.describe("the order and Window segments at 1280px", () => {
  test("name themselves and their keys in Tooltips, with no native title", async ({
    page,
  }) => {
    await openGrid(page, 1280);
    const header = page.locator(".app-header");
    await expect(header.locator('[role="radio"]')).toHaveCount(5);
    await expect(header.locator('[role="radio"][title]')).toHaveCount(0);
    await expect(header.locator('[role="radiogroup"][title]')).toHaveCount(0);
    for (const [name, key] of [
      ["Front Page", "t"],
      ["Latest", "t"],
      ["Today", "g → t"],
      ["Yesterday", "g → y"],
      ["All", "g → a"],
    ]) {
      const segment = radio(page, name);
      await segment.hover();
      const tooltip = segment.locator(".tooltip-bubble");
      await expect(tooltip).toBeVisible();
      await expect(tooltip).toHaveText(`${name}${key}`);
    }
  });
});

/** The inner markup of `control`'s glyph. */
const glyph = (control: Locator) =>
  control.locator("svg").evaluate((svg) => svg.innerHTML);

test("the Scope trigger shows the Tag strip's # glyph", async ({ page }) => {
  await openGrid(page, 1280);
  const trigger = page.getByRole("button", {
    name: "Scope to a tag or feed",
    exact: true,
  });
  await expect(trigger).toBeVisible();
  const header = await glyph(trigger);
  await page.setViewportSize({ width: 390, height: 800 });
  const strip = page
    .getByRole("toolbar", { name: "Tags" })
    .getByRole("button", { name: "Scope to a tag or feed", exact: true });
  await expect(strip).toBeVisible();
  expect(header).toBe(await glyph(strip));
});

for (const width of [1280, 390])
  test.describe(`the empty Scope picker at ${width}px`, () => {
    for (const [name, feeds, copy] of [
      ["with no Feeds", [], "No Feeds yet"],
      [
        "with every Feed muted",
        [feed("daily", "Daily", ["design"], true)],
        "All Feeds muted",
      ],
    ] as const)
      test(`says "${copy}" ${name}`, async ({ page }) => {
        await openGrid(page, width, { feeds: [...feeds] });
        await page
          .getByRole("button", { name: "Scope to a tag or feed", exact: true })
          .filter({ visible: true })
          .click();
        await expect(
          page.getByRole("combobox", { name: "Scope to a tag or feed" }),
        ).toBeFocused();
        await expect(page.getByRole("listbox")).toHaveText(copy);
      });
  });

/** Watches `control` from its next pointerdown for twice the 80ms press
 * delay, and returns when the background it draws, its own or a segment's
 * fill behind it, first changed, if it did, and its transform at the end. */
async function watchPress(control: Locator) {
  await control.evaluate((element) => {
    const drawn = () =>
      [null, "::before"]
        .map((part) => getComputedStyle(element, part).backgroundColor)
        .join(" ");
    const rest = drawn();
    (window as unknown as { press: Promise<unknown> }).press = new Promise(
      (resolve) => {
        element.addEventListener(
          "pointerdown",
          () => {
            const start = performance.now();
            let changedAfter: number | undefined;
            const sample = () => {
              const elapsed = performance.now() - start;
              if (changedAfter === undefined && drawn() !== rest)
                changedAfter = elapsed;
              if (elapsed < 160) return requestAnimationFrame(sample);
              resolve({
                changedAfter,
                transform: getComputedStyle(element).transform,
              });
            };
            sample();
          },
          { once: true, capture: true },
        );
      },
    );
  });
  return () =>
    control.evaluate(
      () =>
        (
          window as unknown as {
            press: Promise<{ changedAfter?: number; transform: string }>;
          }
        ).press,
    );
}

/** Lands a finger on `control`'s centre, moves it `travel` pixels down at
 * once, and returns the lift, which cancels the touch so no tap follows. */
async function touchDown(page: Page, control: Locator, travel = 0) {
  const target = await control.boundingBox();
  if (!target) throw new Error("not laid out");
  const at = {
    x: target.x + target.width / 2,
    y: target.y + target.height / 2,
  };
  const session = await page.context().newCDPSession(page);
  await session.send("Input.dispatchTouchEvent", {
    type: "touchStart",
    touchPoints: [at],
  });
  for (let step = 1; step <= 4 && travel; step++)
    await session.send("Input.dispatchTouchEvent", {
      type: "touchMove",
      touchPoints: [{ x: at.x, y: at.y + (travel * step) / 4 }],
    });
  return async () => {
    await session.send("Input.dispatchTouchEvent", {
      type: "touchCancel",
      touchPoints: [],
    });
    await session.detach();
  };
}

test.describe("a header control's press under touch", () => {
  test.use({ hasTouch: true });

  for (const { width, controls } of [
    {
      width: 1280,
      controls: (page: Page) => [
        page.getByRole("button", { name: "Archive", exact: true }),
        radio(page, "Today"),
        page.getByRole("switch", { name: "Unread" }),
      ],
    },
    {
      width: 390,
      controls: (page: Page) => [
        page.locator(".app-header .header-filter-summary"),
        page
          .locator(".app-header")
          .getByRole("button", { name: "Search", exact: true }),
      ],
    },
  ])
    test(`steps the background after 80ms, unscaled, at ${width}px`, async ({
      page,
    }) => {
      await page.emulateMedia({ reducedMotion: "reduce" });
      await openGrid(page, width);
      for (const control of controls(page)) {
        await expect(control).toBeVisible();
        const pressed = await watchPress(control);
        const lift = await touchDown(page, control);
        const { changedAfter, transform } = await pressed();
        await lift();
        expect(changedAfter).toBeGreaterThanOrEqual(80);
        expect(transform).toBe("none");
      }
    });

  test("leaves the background alone for a quick scroll across it", async ({
    page,
  }) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await openGrid(page, 1280);
    const control = page.getByRole("button", { name: "Archive", exact: true });
    const pressed = await watchPress(control);
    const lift = await touchDown(page, control, 40);
    const result = await pressed();
    await lift();
    expect(result).toEqual({ changedAfter: undefined, transform: "none" });
  });
});
