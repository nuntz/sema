import {
  animationsFinished,
  animationTimeline,
  startedAnimations,
} from "./animations";
import { presses, restingHover } from "./focus";
import { stubGridAPI } from "./grid-header";
import { openReader } from "./reader";
import { activateStandalone, simulateSafeArea } from "./standalone";
import { expect, type Locator, type Page, test } from "./test";
import { landscapePhone, longPress } from "./touch";

// Similar is a full Overlay (#147 D9–D11, #151): it takes focus and keeps
// Tab, returns focus to where it opened from however it closes, and each walk
// is a history entry that Back steps back along.

const feeds = [
  {
    feed_id: "review",
    title: "Review",
    url: "https://example.com/feed",
    connector: "rss",
    tags: [],
  },
];

const item = (id: string, title: string) => ({
  item_id: id,
  feed_id: "review",
  feed_title: "Review",
  connector: "rss",
  url: `https://example.com/${id}`,
  title,
  summary: `Summary of ${title}`,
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
});

const grid = Array.from({ length: 12 }, (_, index) =>
  item(`grid-${index}`, `Grid item ${index}`),
);
const results = Array.from({ length: 4 }, (_, index) =>
  item(`result-${index}`, `Result ${index}`),
);

/** The Similar Items of `source`: `count` of them, each named after it. */
const neighbours = (source: string, count: number) =>
  Array.from({ length: count }, (_, index) =>
    item(`${source}-near-${index}`, `Near ${source} ${index}`),
  );

/** The live grid, with Search answering `results` and Similar answering
 * `count` neighbours of each source; each Similar request is recorded by its
 * source Item ID. The grid's Cursor starts off its first cell. */
async function openApp(page: Page, count = 3, stories: unknown[] = []) {
  const similar: string[] = [];
  await stubGridAPI(page, {
    feeds: () => feeds,
    counts: () => ({ review: { all: grid.length, unread: grid.length } }),
    items: () => grid,
    answer: async (_request, url, route) => {
      if (url.pathname === "/api/stories") {
        await route.fulfill({ json: { stories } });
        return true;
      }
      if (url.pathname === "/api/search") {
        await route.fulfill({
          json: {
            matches: { window: results, archive: [] },
            related: { window: [], archive: [] },
            semantic_available: true,
          },
        });
        return true;
      }
      const source = url.pathname.match(/^\/api\/items\/([^/]+)\/similar$/);
      if (source) {
        const id = decodeURIComponent(source[1]);
        similar.push(id);
        await route.fulfill({ json: { items: neighbours(id, count) } });
        return true;
      }
      // A Keep reads the Kept count from its answer, and is undone without.
      if (url.pathname.endsWith("/heart")) {
        await route.fulfill({ json: { heart_count: 1 } });
        return true;
      }
      return false;
    },
  });
  await page.goto("/");
  await expect(gridCell(page, "grid-0")).toBeVisible();
  // The Cursor moves off the first cell, so focus that went back to the top
  // would show.
  await page.keyboard.press("j");
  const cursor = page.locator(".grid-scroll .grid-cell.focused");
  await expect(cursor).not.toHaveAttribute("data-item-id", "grid-0");
  const cursorID = await cursor.getAttribute("data-item-id");
  if (!cursorID) throw new Error("no grid Cursor");
  await expect(cellControl(page, cursorID)).toBeFocused();
  return { similar, cursorID, cursorTitle: `Grid item ${cursorID.slice(5)}` };
}

const gridCell = (page: Page, id: string) =>
  page.locator(`.grid-scroll [data-item-id="${id}"]`);
const cellControl = (page: Page, id: string) =>
  gridCell(page, id).locator(".cell-main");
const similarTo = (page: Page, title: string) =>
  page.getByRole("dialog", { name: `Similar to ${title}` });
const anySimilar = (page: Page) =>
  page.getByRole("dialog", { name: /^Similar to / });
const similarCell = (page: Page, id: string) =>
  anySimilar(page).locator(`[data-similar-id="${id}"]`);

/** Whether focus lies inside `locator`. */
const holdsFocus = (locator: Locator) =>
  locator.evaluate((element) => element.contains(document.activeElement));

/** Where each test opens Similar from, returning the control focus returns
 * to and the source's title. */
type App = Awaited<ReturnType<typeof openApp>>;
const origins = {
  "r on a grid cell": async (page: Page, app: App) => {
    await page.keyboard.press("r");
    return {
      origin: cellControl(page, app.cursorID),
      title: app.cursorTitle,
    };
  },
  "the Similar action on a result": async (page: Page) => {
    await page.keyboard.press("/");
    await page.keyboard.type("topic");
    const cell = page.locator('.search-results [data-search-id="result-2"]');
    const action = cell.getByRole("button", { name: "Similar", exact: true });
    // The action row takes the pointer once it is over the cell.
    await cell.hover();
    await action.click();
    return { origin: action, title: "Result 2" };
  },
  "the reader": async (page: Page, app: App) => {
    await page.keyboard.press("Enter");
    await expect(openReader(page)).toBeVisible();
    const action = openReader(page).getByRole("button", {
      name: "Similar",
      exact: true,
    });
    await action.click();
    return { origin: action, title: app.cursorTitle };
  },
};

/** The ways Similar closes, each by the user. */
const closers = {
  Escape: (page: Page) => page.keyboard.press("Escape"),
  Back: (page: Page) => page.goBack(),
  "the scrim": (page: Page) => page.mouse.click(40, 400),
  Close: (page: Page) =>
    anySimilar(page).getByRole("button", { name: "Close Similar" }).click(),
};

test.describe("Similar's focus", () => {
  test.use({ viewport: { width: 1280, height: 800 } });

  for (const [from, open] of Object.entries(origins))
    for (const [by, close] of Object.entries(closers))
      test(`opened from ${from}, it takes focus, keeps Tab and ${by} returns it`, async ({
        page,
      }) => {
        const app = await openApp(page);
        const { origin, title } = await open(page, app);
        const dialog = similarTo(page, title);
        await expect(dialog).toBeVisible();
        await expect(dialog.locator("[data-similar-id]")).toHaveCount(3);
        await expect.poll(() => holdsFocus(dialog)).toBe(true);

        // Tab and Shift+Tab, past as many stops as Similar holds, never leave.
        const stops = await dialog
          .locator("button, a[href]")
          .evaluateAll((all) => all.length);
        for (const key of ["Tab", "Shift+Tab"])
          for (let step = 0; step <= stops; step++) {
            await page.keyboard.press(key);
            await expect.poll(() => holdsFocus(dialog)).toBe(true);
          }

        await close(page);
        await expect(anySimilar(page)).toHaveCount(0);
        await expect(origin).toBeFocused();
      });
});

test("the Similar action draws its own icon, not Search's magnifier, a Story's layers or Copy link", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  // A Story on the grid shows its layers beside its Source count.
  await openApp(page, 3, [
    {
      story_id: "story",
      source_count: 2,
      order_key: 0,
      size: "L",
      items: [item("story-0", "Story lead"), item("story-1", "Story member")],
    },
  ]);
  const layers = page.locator(
    '.grid-scroll [role="img"][aria-label="2 sources"]',
  );
  await expect(layers).toBeVisible();
  await page.keyboard.press("/");
  await page.keyboard.type("topic");
  const cell = page.locator('.search-results [data-search-id="result-0"]');
  await expect(cell).toBeVisible();
  const glyphs = {
    similar: cell.getByRole("button", { name: "Similar", exact: true }),
    copy: cell.getByRole("button", { name: "Copy link" }),
    search: page.locator(".search-field"),
    layers,
  };
  const glyph = (locator: Locator) =>
    locator
      .locator("svg")
      .first()
      .evaluate((svg) => svg.innerHTML);
  for (const other of ["copy", "search", "layers"] as const)
    await expect
      .poll(async () =>
        (await glyph(glyphs.similar)) === (await glyph(glyphs[other]))
          ? `draws ${other}'s glyph`
          : "its own",
      )
      .toBe("its own");
});

test.describe("a walk through Similar", () => {
  test.use({ viewport: { width: 1280, height: 800 } });

  test("r and the Similar action each walk, Back steps back along the walk, and Escape closes it", async ({
    page,
  }) => {
    const { similar, cursorID, cursorTitle } = await openApp(page);
    const first = `${cursorID}-near-0`;
    await page.keyboard.press("r");
    await expect(similarTo(page, cursorTitle)).toBeVisible();
    await expect(similarCell(page, first)).toBeVisible();

    // r walks from the first cell, and its Similar action walks by pointer.
    await page.keyboard.press("r");
    await expect(similarTo(page, `Near ${cursorID} 0`)).toBeVisible();
    const pointed = similarCell(page, `${first}-near-1`);
    await pointed.hover();
    await pointed.getByRole("button", { name: "Similar", exact: true }).click();
    await expect(similarTo(page, `Near ${first} 1`)).toBeVisible();
    await expect(similarCell(page, `${first}-near-1-near-0`)).toBeVisible();
    // Off the cells, so the pointer puts Similar's focus on none of them.
    await page.mouse.move(0, 0);

    await page.goBack();
    await expect(similarTo(page, `Near ${cursorID} 0`)).toBeVisible();
    await expect(similarCell(page, `${first}-near-0`)).toBeVisible();
    await page.goBack();
    await expect(similarTo(page, cursorTitle)).toBeVisible();
    await expect(similarCell(page, first)).toBeVisible();
    expect(similar).toEqual([
      cursorID,
      first,
      `${first}-near-1`,
      first,
      cursorID,
    ]);

    // Escape closes the whole walk at once, back to the grid's Cursor.
    await page.keyboard.press("r");
    await expect(similarTo(page, `Near ${cursorID} 0`)).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(anySimilar(page)).toHaveCount(0);
    await expect(cellControl(page, cursorID)).toBeFocused();
    // Back now leaves nothing of Similar to step through.
    await page.keyboard.press("r");
    await expect(similarTo(page, cursorTitle)).toBeVisible();
    await page.goBack();
    await expect(anySimilar(page)).toHaveCount(0);
  });
});

test("a mouse at rest over Similar leaves its cells' focus to the keys", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  const { cursorID } = await openApp(page, 60);
  await page.keyboard.press("r");
  const cell = (index: number) =>
    similarCell(page, `${cursorID}-near-${index}`);
  await cell(4).hover();
  await expect(cell(4)).toHaveClass(/\bfocused\b/);
  for (let next = 5; next < 45; next++) {
    await page.keyboard.press("j");
    await restingHover(page);
    await expect(cell(next)).toHaveClass(/\bfocused\b/);
  }
  await cell(40).hover();
  await expect(cell(40)).toHaveClass(/\bfocused\b/);
});

// A focused button in a Similar cell keeps Enter for itself, and Enter on the
// cell opens its reader. Before, Similar's keys opened the focused cell's
// reader from its Boost too (#153).
test.describe("Enter in Similar", () => {
  test.use({ viewport: { width: 1280, height: 800 } });

  test("on a cell's focused Boost presses it, and on the cell opens its reader", async ({
    page,
  }) => {
    const { cursorID, cursorTitle } = await openApp(page);
    await page.keyboard.press("r");
    await expect(similarTo(page, cursorTitle)).toBeVisible();
    const boost = similarCell(page, `${cursorID}-near-0`).getByRole("button", {
      name: "Boost",
      exact: true,
    });
    await boost.focus();
    await page.keyboard.press("Enter");
    await expect(boost).toHaveAttribute("aria-pressed", "true");
    await expect(page.locator(".reader")).toHaveCount(0);

    await page.keyboard.press("ArrowRight");
    await expect(similarCell(page, `${cursorID}-near-1`)).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(openReader(page).locator("h1")).toHaveText(
      `Near ${cursorID} 1`,
    );
  });
});

// A press used to remount the cell, as the Item it shows became a new object,
// and focus fell to the page (#154).
test.describe("a press in a Similar cell", () => {
  test.use({ viewport: { width: 1280, height: 800 } });

  for (const [by, press] of Object.entries(presses))
    test(`on Boost, Bury or Keep by ${by} keeps focus on the control`, async ({
      page,
    }) => {
      const { cursorID, cursorTitle } = await openApp(page);
      await page.keyboard.press("r");
      await expect(similarTo(page, cursorTitle)).toBeVisible();
      const cursor = anySimilar(page).locator(".match-cell.focused");
      const attribute = "data-similar-id";
      for (const [index, name] of ["Boost", "Bury", "Keep"].entries()) {
        const id = `${cursorID}-near-${index}`;
        const cell = similarCell(page, id);
        const control = cell.getByRole("button", { name, exact: true });
        await expect(control).toHaveAttribute("aria-pressed", "false");
        // The pointer puts the Cursor on the cell, and the press leaves it.
        await cell.hover();
        await expect(cursor).toHaveAttribute(attribute, id);
        await press(cell, control);
        await expect(control).toHaveAttribute("aria-pressed", "true");
        await expect(control).toBeFocused();
        await expect(cursor).toHaveAttribute(attribute, id);
      }
    });
});

/** Records, from now on, every animation and transition started on Similar or
 * inside it, by `element.animate` or by CSS, each as "what on which element";
 * the unread dots' fade aside.
 * Held across Similar's unmount, so a step can read what a close started
 * after the close has removed it. */
async function recordSimilarMotion(page: Page) {
  await page.evaluate(() => {
    const log: string[] = [];
    (window as unknown as { similarMotion: string[] }).similarMotion = log;
    // A cell's unread dot fades in as it renders, which isn't Similar's.
    const onSimilar = (target: EventTarget | null) =>
      target instanceof Element &&
      target.closest(".similar-layer") !== null &&
      !target.matches(".unread-dot");
    const name = (target: Element) => `.${[...target.classList].join(".")}`;
    const animate = Element.prototype.animate;
    Element.prototype.animate = function (...args) {
      if (onSimilar(this)) log.push(`animate() on ${name(this)}`);
      return animate.apply(this, args);
    };
    for (const type of ["animationstart", "transitionrun"])
      document.addEventListener(
        type,
        (event) => {
          if (onSimilar(event.target))
            log.push(`${type} on ${name(event.target as Element)}`);
        },
        true,
      );
  });
  return () =>
    page.evaluate(
      () => (window as unknown as { similarMotion: string[] }).similarMotion,
    );
}

const layer = (page: Page) => page.locator(".similar-layer");
/** Similar's own motion: a cell's unread dot fades in as it renders. */
const similarMotion = (page: Page) =>
  startedAnimations(layer(page), { durations: true, except: [".unread-dot"] });
const moves180ms = [
  "animate() on .sheet-scrim-visual for 180ms",
  "animate() on .similar-overlay for 180ms",
];

// Similar is an occasional surface (input-modality.ts, #147 D9): it opens
// and closes in 180ms for a pointer or a finger, and in place for a key, each
// step asking the input behind it. Each step holds the animation timeline, so
// a poll reads the first frame of whatever the step started.
test.describe("Similar's motion", () => {
  test("a key opens it in place, and a pointer's close moves it out", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    const { cursorTitle } = await openApp(page);
    const hold = await animationTimeline(page);

    await hold(true);
    await page.keyboard.press("r");
    await expect(similarTo(page, cursorTitle)).toBeVisible();
    await expect(anySimilar(page).locator("[data-similar-id]")).toHaveCount(3);
    await expect.poll(() => similarMotion(page)).toEqual([]);

    await anySimilar(page)
      .getByRole("button", { name: "Close Similar" })
      .click();
    await expect.poll(() => similarMotion(page)).toEqual(moves180ms);
    await hold(false);
    await expect(layer(page)).toHaveCount(0);
  });

  test("a pointer opens it in 180ms, and a key closes it in place", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    const { cursorTitle } = await openApp(page);
    await page.keyboard.press("Enter");
    await expect(openReader(page)).toBeVisible();
    const hold = await animationTimeline(page);

    await hold(true);
    await openReader(page)
      .getByRole("button", { name: "Similar", exact: true })
      .click();
    await expect(similarTo(page, cursorTitle)).toBeVisible();
    await expect.poll(() => similarMotion(page)).toEqual(moves180ms);
    await hold(false);
    await expect.poll(() => similarMotion(page)).toEqual([]);

    const motion = await recordSimilarMotion(page);
    await hold(true);
    await page.keyboard.press("Escape");
    await expect(layer(page)).toHaveCount(0);
    expect(await motion()).toEqual([]);
  });

  test.describe("by touch", () => {
    test.use({ hasTouch: true, viewport: { width: 390, height: 844 } });

    test("a finger opens and closes it in 180ms", async ({ page }) => {
      const { cursorID, cursorTitle } = await openApp(page);
      const hold = await animationTimeline(page);
      const press = await gridCell(page, cursorID)
        .locator(".cell-main")
        .evaluate((element) => {
          const rect = element.getBoundingClientRect();
          return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 };
        });
      const session = await page.context().newCDPSession(page);
      await session.send("Input.dispatchTouchEvent", {
        type: "touchStart",
        touchPoints: [press],
      });
      const sheet = page.getByRole("dialog", {
        name: `Actions for ${cursorTitle}`,
      });
      await expect(sheet).toBeVisible();
      await session.send("Input.dispatchTouchEvent", {
        type: "touchEnd",
        touchPoints: [],
      });
      await session.detach();

      await hold(true);
      await sheet.getByRole("button", { name: "Similar" }).tap();
      await expect(similarTo(page, cursorTitle)).toBeVisible();
      await expect.poll(() => similarMotion(page)).toEqual(moves180ms);
      await hold(false);
      await expect.poll(() => similarMotion(page)).toEqual([]);

      await hold(true);
      await anySimilar(page)
        .getByRole("button", { name: "Close Similar" })
        .tap();
      await expect.poll(() => similarMotion(page)).toEqual(moves180ms);
      await hold(false);
      await expect(layer(page)).toHaveCount(0);
    });
  });
});

/** What Similar's overlay itself started, with each one's transforms. */
const overlayTransforms = (page: Page) =>
  startedAnimations(page.locator(".similar-overlay"), {
    except: [".unread-dot"],
    frames: "transform",
  });

// A phone on its side lays Similar out as a drawer, which a finger drags down
// by its grabber and header, so under touch it enters and leaves downward
// too, rather than sideways the way a mouse sees it go (#147 S7).
test.describe(`Similar under touch at ${landscapePhone.width}×${landscapePhone.height}`, () => {
  test.use({ hasTouch: true, viewport: landscapePhone });

  test("enters and leaves downward, the way it drags", async ({ page }) => {
    const { cursorID, cursorTitle } = await openApp(page);
    const hold = await animationTimeline(page);
    const sheet = await longPress(
      page,
      gridCell(page, cursorID).locator(".cell-main"),
      cursorTitle,
    );
    await hold(true);
    await sheet.getByRole("button", { name: "Similar" }).tap();
    await expect(similarTo(page, cursorTitle)).toBeVisible();
    await expect
      .poll(() => overlayTransforms(page))
      .toEqual([
        "animate() on .similar-overlay transform translateY(100%) → matrix(1, 0, 0, 1, 0, 0)",
      ]);
    await hold(false);
    await expect.poll(() => overlayTransforms(page)).toEqual([]);

    await hold(true);
    await anySimilar(page).getByRole("button", { name: "Close Similar" }).tap();
    await expect
      .poll(() => overlayTransforms(page))
      .toEqual([
        "animate() on .similar-overlay transform matrix(1, 0, 0, 1, 0, 0) → translateY(100%)",
      ]);
    await hold(false);
    await expect(layer(page)).toHaveCount(0);
  });
});

/** The centre of `locator`, read once Similar has settled in place. */
const centreOf = async (locator: Locator) => {
  await animationsFinished(layer(locator.page()), { subtree: true });
  return locator.evaluate((element) => {
    const rect = element.getBoundingClientRect();
    return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 };
  });
};

/** A finger down at `from`, moved `by` pixels down in steps, then lifted;
 * `slowly` spends a second on it, too slow to count as a flick. */
async function dragDown(
  page: Page,
  from: { x: number; y: number },
  by: number,
  slowly = false,
) {
  const session = await page.context().newCDPSession(page);
  const touch = (type: "touchStart" | "touchMove" | "touchEnd", y: number) =>
    session.send("Input.dispatchTouchEvent", {
      type,
      touchPoints: type === "touchEnd" ? [] : [{ x: from.x, y }],
    });
  await touch("touchStart", from.y);
  for (let step = 1; step <= 4; step++)
    await touch("touchMove", from.y + (by * step) / 4);
  if (slowly) await page.clock.fastForward(1000);
  await touch("touchEnd", from.y + by);
  await session.detach();
}

// Similar drags down by its grabber and header, as the header's sheets do,
// while its cells keep their vertical pan (#147 D11). Before, pan-y on the
// whole of Similar let the browser cancel the drag to pan.
for (const viewport of [{ width: 390, height: 844 }, landscapePhone])
  test.describe(`Similar under touch at ${viewport.width}×${viewport.height}`, () => {
    test.use({ hasTouch: true, viewport });

    for (const part of ["grabber", "header"] as const)
      test(`a drag from its ${part} dismisses it, and a short one snaps back`, async ({
        page,
      }) => {
        const { cursorID, cursorTitle } = await openApp(page);
        await page.keyboard.press("r");
        const dialog = similarTo(page, cursorTitle);
        await expect(dialog).toBeVisible();
        const handle = dialog.locator(
          part === "grabber" ? ".similar-grabber" : "header h2",
        );
        const from = await centreOf(handle);

        await dragDown(page, from, 24, true);
        await expect(dialog).toBeVisible();
        await expect
          .poll(() =>
            dialog.evaluate((element) => getComputedStyle(element).transform),
          )
          .toBe("matrix(1, 0, 0, 1, 0, 0)");

        await dragDown(page, from, 240);
        await expect(anySimilar(page)).toHaveCount(0);
        await expect(cellControl(page, cursorID)).toBeFocused();
      });
  });

// Under touch the cells' action rows are hidden, so the last of them is no
// stop: before, Tab from the last cell left Similar, and Shift+Tab from Close
// focused nothing (#153).
for (const viewport of [{ width: 390, height: 844 }, landscapePhone])
  test.describe(`Similar's Tab under touch at ${viewport.width}×${viewport.height}`, () => {
    test.use({ hasTouch: true, viewport });

    test("wraps between Close and the last cell's open target", async ({
      page,
    }) => {
      const { cursorID, cursorTitle } = await openApp(page);
      await page.keyboard.press("r");
      const dialog = similarTo(page, cursorTitle);
      await expect(dialog.locator("[data-similar-id]")).toHaveCount(3);
      const lastCell = similarCell(page, `${cursorID}-near-2`);
      await expect(
        lastCell.getByRole("button", { name: "Copy link" }),
      ).toBeHidden();
      const close = dialog.getByRole("button", { name: "Close Similar" });
      const lastOpen = lastCell.locator(".cell-main");

      await lastOpen.focus();
      await page.keyboard.press("Tab");
      await expect(close).toBeFocused();
      await close.focus();
      await page.keyboard.press("Shift+Tab");
      await expect(lastOpen).toBeFocused();
    });
  });

test("in the installed app, Similar's last row clears the home indicator", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const { cursorTitle } = await openApp(page, 16);
  await simulateSafeArea(page, { top: 47, bottom: 34 });
  await activateStandalone(page);
  await page.keyboard.press("r");
  const dialog = similarTo(page, cursorTitle);
  await expect(dialog.locator("[data-similar-id]")).toHaveCount(16);
  await animationsFinished(layer(page), { subtree: true });
  // Scrolled to its end, the last row lies above the bottom inset, and the
  // list is long enough to scroll.
  await expect
    .poll(() =>
      dialog.evaluate((element) => {
        const body = element.querySelector<HTMLElement>(".similar-body");
        const last = element.querySelector("[data-similar-id]:last-of-type");
        if (!body || !last) return "missing the body or its last cell";
        if (body.scrollHeight <= body.clientHeight) return "doesn't scroll";
        body.scrollTop = body.scrollHeight;
        const gap = window.innerHeight - last.getBoundingClientRect().bottom;
        return gap >= 34 ? "clear" : `${gap}px above the screen's foot`;
      }),
    )
    .toBe("clear");
});

// The grid's sheet, in its order, without the rows only a grid cell has.
const sheetRows = ["Boost", "Similar", "Bury", "Keep", "Copy link"];

// Touch drops the hover action rows of result and Similar cells, and a long
// press opens the grid's action sheet in their place (#147 D11).
for (const viewport of [{ width: 390, height: 844 }, landscapePhone])
  test.describe(`a long press at ${viewport.width}×${viewport.height}`, () => {
    test.use({ hasTouch: true, viewport });

    test("on a Similar cell opens the action sheet over Similar, whose Similar walks", async ({
      page,
    }) => {
      const { cursorID, cursorTitle } = await openApp(page);
      await page.keyboard.press("r");
      const dialog = similarTo(page, cursorTitle);
      const cell = similarCell(page, `${cursorID}-near-1`);
      await expect(cell).toBeVisible();
      await expect(cell.locator(".cell-actions")).toBeHidden();
      await animationsFinished(layer(page), { subtree: true });

      const sheet = await longPress(page, cell, `Near ${cursorID} 1`);
      await expect(sheet.getByRole("button")).toHaveText(sheetRows);
      await expect(sheet.getByRole("button").first()).toBeFocused();
      // The press opened nothing under it.
      await expect(openReader(page)).toHaveCount(0);
      await sheet.getByRole("button", { name: "Similar" }).tap();
      await expect(sheet).toHaveCount(0);
      await expect(similarTo(page, `Near ${cursorID} 1`)).toBeVisible();
      await page.goBack();
      await expect(dialog).toBeVisible();
    });

    test("on a result opens the action sheet, whose Boost Boosts it", async ({
      page,
    }) => {
      await openApp(page);
      await page.keyboard.press("/");
      await page.keyboard.type("topic");
      const cell = page.locator('.search-results [data-search-id="result-1"]');
      await expect(cell).toBeVisible();
      await expect(cell.locator(".cell-actions")).toBeHidden();

      const sheet = await longPress(page, cell, "Result 1");
      await expect(sheet.getByRole("button")).toHaveText(sheetRows);
      await expect(openReader(page)).toHaveCount(0);
      await sheet.getByRole("button", { name: "Boost" }).tap();
      await expect(sheet).toHaveCount(0);
      await expect(cell).toHaveAttribute("data-signal", "1");
      await expect(
        cell.locator('.signal-mobile-chip[data-action="boost"]'),
      ).toBeVisible();
    });
  });
