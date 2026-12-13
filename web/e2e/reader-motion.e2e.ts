import { phoneViewportMaxWidth } from "../src/viewport";
import {
  animationsFinished,
  animationTimeline,
  startedAnimations,
} from "./animations";
import { openGrid } from "./grid-fixture";
import { pressToScroll } from "./key-scroll";
import { openReader } from "./reader";
import { expect, type Page, test } from "./test";
import { line, touchFrames } from "./touch";

// What starts on the page as the reader opens, scrolls, goes Next and closes,
// for each input, at a phone's width and a desktop's, as the full list rather
// than the properties a check thought of (#89, #206). The reader is core
// navigation: it slides for touch alone (input-modality.ts), and the grid
// under it follows the reader's slide or stays put with it. The phone toolbar
// is an occasional surface, as the Tag strip is: it collapses and expands in
// place for a key and with motion for a wheel or a finger. The crumb and the
// scrolled title crossfade for every input.

const body =
  "<p>An ordinary paragraph of article text, long enough to scroll the reader a good way.</p>".repeat(
    40,
  );

/** Every animation the page started, as `startedAnimations` names it, with
 * its duration. Left out: the grid's cells under the reader, which change
 * state as an Item is Read or the Cursor moves rather than move, and a
 * hovered control's tooltip, which fades on its own timer; under reduced
 * motion, too, what the floor alone starts on elements that declare no
 * transition. The grid is named `.grid-scroll` alone: its other classes are
 * layout's and the Cursor's. */
async function moving(page: Page, reduced: boolean) {
  const started = await startedAnimations(page.locator("html"), {
    durations: true,
    except: [".grid-scroll *", ".tooltip-bubble"],
    undeclared: !reduced,
  });
  const named = started
    .map((entry) => entry.replace(/ on \.grid-scroll\S*/, " on .grid-scroll"))
    .sort();
  // At the floor one property can start twice in a step, as a hovered
  // control's colour does; each surface counts once there.
  return reduced ? [...new Set(named)] : named;
}

/** Whatever the page started that outlasts reduced motion's 0.01ms floor,
 * the undeclared included. */
async function pastFloor(page: Page) {
  const started = await startedAnimations(page.locator("html"), {
    durations: true,
  });
  return started.filter(
    (entry) => Number(entry.match(/ for ([\d.]+)ms$/)?.[1]) > 0.01,
  );
}

const crossfade = [
  "transition:opacity on .reader-crumb for 220ms",
  "transition:opacity on .reader-title for 220ms",
];
// The read-progress fill follows a wheel's or a finger's scroll; after a key
// it jumps (#206).
const fill = ["transition:width on .read-progress__fill for 80ms"];
const toolbar = (collapsed: boolean) => [
  `transition:height on .reader-bottom-actions${collapsed ? ".collapsed" : ""} for 200ms`,
  "transition:height on .reader-bottom-actions__row for 200ms",
  "transition:opacity on .reader-bottom-actions__row for 200ms",
];
// Boost and Bury among them, which under reduced motion change at once
// (styles.css).
const judges = [
  "transition:background-color on .chrome-btn.chrome-btn--quiet for 220ms",
  "transition:background-color on .chrome-btn.chrome-btn--quiet for 220ms",
];
// The desktop header's quiet controls take a fill once the article scrolls.
const scrolledChrome = [
  ...judges,
  "transition:background-color on .chrome-btn.chrome-btn--quiet.chrome-btn--original.has-tooltip for 220ms",
  "transition:background-color on .chrome-btn.chrome-btn--quiet.has-tooltip for 220ms",
  "transition:background-color on .chrome-btn.chrome-btn--quiet.has-tooltip for 220ms",
  "transition:color on .chrome-btn.chrome-btn--hold.has-tooltip for 220ms",
];
// Previous on the desktop header wakes once Next leaves the first Item.
const previousWakes = [
  "transition:color on .chrome-btn.chrome-btn--icon.chrome-btn--prev for 220ms",
];
// The desktop header's Next gives up its emphasis on the last Item.
const nextSleeps = [
  "transition:background-color on .chrome-btn.chrome-btn--emphasis for 220ms",
  "transition:color on .chrome-btn.chrome-btn--emphasis for 220ms",
];
const slideIn = [
  "reader-in on .reader for 220ms",
  "transition:filter on .grid-scroll for 220ms",
  "transition:transform on .grid-scroll for 220ms",
];
const slideOut = [
  "transition:filter on .grid-scroll for 220ms",
  "transition:transform on .grid-scroll for 220ms",
  "transition:transform on .reader.closing for 220ms",
];
const list = (...parts: string[][]) => parts.flat().sort();

/** The App over three articles, the first focused, with the timeline held
 * once `step` starts each change. */
async function openWalk(page: Page, width: number, reduced: boolean) {
  if (reduced) await page.emulateMedia({ reducedMotion: "reduce" });
  await page.clock.install();
  await page.setViewportSize({ width, height: 800 });
  const { cell } = await openGrid(page, "body", false, "M", {
    second: "article",
    third: true,
    body,
  });
  const hold = await animationTimeline(page);
  const html = page.locator("html");
  /** Lets whatever the last change started finish, then holds the timeline
   * and makes the next change, so its animations stay listed. */
  const step = async (change: () => Promise<unknown>) => {
    await hold(false);
    await animationsFinished(html, { subtree: true });
    await hold(true);
    await change();
  };
  /** Holds the clock, so a closing reader stays mounted for the check. */
  const holdClose = async () =>
    page.clock.pauseAt((await page.evaluate(() => Date.now())) + 1_000);
  return { cell, step, holdClose };
}

const reader = (page: Page) => page.locator(".reader");
const title = (page: Page) => openReader(page).locator(".article h1");
const header = (page: Page) => page.locator(".app-header--reader");
const bottomBar = (page: Page) => page.locator(".reader-bottom-actions");
const nextButton = (page: Page) =>
  openReader(page)
    .getByRole("button", { name: /^Next item$/i })
    .filter({ visible: true });

/** Scrolls the article by a finger dragging up from the middle. */
const dragUp = (page: Page, width: number) =>
  touchFrames(
    page,
    line({ x: width / 2, y: 600 }, { x: width / 2, y: 200 }, 10).map(
      (point) => [point],
    ),
  );

/** Swipes the article left, past the commit distance, to Next. */
const swipeNext = (page: Page, width: number) =>
  touchFrames(
    page,
    line({ x: width - 30, y: 500 }, { x: 30, y: 500 }, 10).map((point) => [
      point,
    ]),
  );

// Under reduced motion every surface still changes as it does for its input,
// but at the 0.01ms floor styles.css gives every animation, and the phone
// toolbar not at all; the close is checked while the reader is still leaving
// (#206).
for (const reduced of [false, true]) {
  for (const width of [390, 1280]) {
    const phone = width < phoneViewportMaxWidth;
    const motion = reduced ? " under reduced motion" : "";
    /** The full list a step starts, under reduced motion at the floor, but
     * for Boost's and Bury's fill. */
    const expected = (...parts: string[][]) => {
      const all = list(...parts);
      if (!reduced) return all;
      const floor = all
        .filter((entry) => !judges.includes(entry))
        .map((entry) => entry.replace(/ for [\d.]+ms$/, " for 0.01ms"));
      return [...new Set(floor)].sort();
    };
    const bar = (collapsed: boolean) => (reduced ? [] : toolbar(collapsed));
    /** Waits for the step's animations to be the `parts`' full list, and,
     * under reduced motion, for none to outlast the floor. */
    const settles = async (page: Page, ...parts: string[][]) => {
      await expect
        .poll(() => moving(page, reduced))
        .toEqual(expected(...parts));
      if (reduced) expect(await pastFloor(page)).toEqual([]);
    };

    test(`at ${width}px${motion} a key opens and closes the reader in place`, async ({
      page,
    }) => {
      const { step, holdClose } = await openWalk(page, width, reduced);
      await step(() => page.keyboard.press("Enter"));
      await expect(title(page)).toHaveText("Image article");
      await settles(page);

      await holdClose();
      await step(() => page.keyboard.press("Escape"));
      await expect(reader(page)).toHaveClass(/closing/);
      await settles(page);
    });

    test(`at ${width}px${motion} PageDown, Space and a key Next fold the toolbar in place`, async ({
      page,
    }) => {
      const { step } = await openWalk(page, width, reduced);
      await page.keyboard.press("Enter");
      await expect(title(page)).toHaveText("Image article");
      const scroller = openReader(page).locator(".reader-scroll");

      for (const [key, scrolled] of [
        ["PageDown", true],
        ["Home", false],
        [" ", true],
      ] as const) {
        await step(() => pressToScroll(page, scroller, key));
        if (scrolled)
          await expect(header(page)).toHaveAttribute("data-scrolled");
        else await expect(header(page)).not.toHaveAttribute("data-scrolled");
        if (phone && scrolled)
          await expect(bottomBar(page)).toHaveClass(/collapsed/);
        else if (phone)
          await expect(bottomBar(page)).not.toHaveClass(/collapsed/);
        await settles(page, crossfade, phone ? [] : scrolledChrome);
      }

      await step(() => page.keyboard.press("j"));
      await expect(title(page)).toHaveText("Other article");
      await expect(header(page)).not.toHaveAttribute("data-scrolled");
      if (phone) await expect(bottomBar(page)).not.toHaveClass(/collapsed/);
      await settles(
        page,
        crossfade,
        phone ? [] : [...scrolledChrome, ...previousWakes],
      );
    });

    test(`at ${width}px${motion} a mouse opens and closes the reader in place`, async ({
      page,
    }) => {
      const { cell, step, holdClose } = await openWalk(page, width, reduced);
      await step(() => cell.locator(".cell-main").click());
      await expect(title(page)).toHaveText("Image article");
      await settles(page);

      await holdClose();
      await step(() => openReader(page).locator(".reader-back").click());
      await expect(reader(page)).toHaveClass(/closing/);
      await settles(page);
    });

    test(`at ${width}px${motion} a wheel folds the toolbar with motion, and a click on Next keeps it`, async ({
      page,
    }) => {
      const { cell, step } = await openWalk(page, width, reduced);
      await cell.locator(".cell-main").click();
      await expect(title(page)).toHaveText("Image article");

      await page.mouse.move(width / 2, 400);
      await step(() => page.mouse.wheel(0, 600));
      await expect(header(page)).toHaveAttribute("data-scrolled");
      if (phone) await expect(bottomBar(page)).toHaveClass(/collapsed/);
      await settles(page, crossfade, fill, phone ? bar(true) : scrolledChrome);

      if (phone) {
        await step(() => page.mouse.wheel(0, -200));
        await expect(bottomBar(page)).not.toHaveClass(/collapsed/);
        await settles(page, fill, bar(false));
      }

      await step(() => nextButton(page).click());
      await expect(title(page)).toHaveText("Other article");
      await expect(header(page)).not.toHaveAttribute("data-scrolled");
      await settles(
        page,
        crossfade,
        fill,
        phone ? [] : [...scrolledChrome, ...previousWakes],
      );
    });

    test.describe("on a touch screen", () => {
      test.use({ hasTouch: true });

      test(`at ${width}px${motion} a finger slides the reader in and out, the grid under it too`, async ({
        page,
      }) => {
        const { cell, step, holdClose } = await openWalk(page, width, reduced);
        await step(() => cell.locator(".cell-main").tap());
        await expect(title(page)).toHaveText("Image article");
        await settles(page, slideIn);

        await holdClose();
        await step(() => openReader(page).locator(".reader-back").tap());
        await expect(reader(page)).toHaveClass(/closing/);
        await settles(page, slideOut);
      });

      test(`at ${width}px${motion} a finger folds the toolbar with motion, and a swipe carries the article to Next`, async ({
        page,
      }) => {
        const { cell, step } = await openWalk(page, width, reduced);
        await cell.locator(".cell-main").tap();
        await expect(title(page)).toHaveText("Image article");

        await step(() => dragUp(page, width));
        await expect(header(page)).toHaveAttribute("data-scrolled");
        if (phone) await expect(bottomBar(page)).toHaveClass(/collapsed/);
        await settles(
          page,
          crossfade,
          fill,
          phone ? bar(true) : scrolledChrome,
        );

        await step(() => swipeNext(page, width));
        await expect(title(page)).toHaveText("Other article");
        await expect(header(page)).not.toHaveAttribute("data-scrolled");
        if (phone) await expect(bottomBar(page)).not.toHaveClass(/collapsed/);
        await settles(
          page,
          crossfade,
          fill,
          ["transition:transform on .reader-scroll for 200ms"],
          phone ? bar(false) : [...scrolledChrome, ...previousWakes],
        );

        await step(() => nextButton(page).tap());
        await expect(title(page)).toHaveText("Third article");
        await settles(page, phone ? [] : nextSleeps);
      });
    });
  }
}
