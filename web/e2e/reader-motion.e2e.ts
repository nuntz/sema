import {
  animationsFinished,
  animationTimeline,
  startedAnimations,
} from "./animations";
import { openGrid } from "./grid-fixture";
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
// scrolled title crossfade for every input, and the reading progress fills.

const body =
  "<p>An ordinary paragraph of article text, long enough to scroll the reader a good way.</p>".repeat(
    40,
  );

/** Every animation the page started, as `startedAnimations` names it, with
 * its duration. Left out: the grid's cells under the reader, which change
 * state as an Item is Read or the Cursor moves rather than move, and a
 * hovered control's tooltip, which fades on its own timer. The grid is named
 * `.grid-scroll` alone: its other classes are layout's and the Cursor's. */
async function moving(page: Page) {
  const started = await startedAnimations(page.locator("html"), {
    durations: true,
    except: [".grid-scroll *", ".tooltip-bubble"],
  });
  return started
    .map((entry) => entry.replace(/ on \.grid-scroll\S*/, " on .grid-scroll"))
    .sort();
}

const crossfade = [
  "transition:opacity on .reader-crumb for 220ms",
  "transition:opacity on .reader-title for 220ms",
];
// The read progress fill, an unclassed <i>.
const progress = ["transition:width on . for 80ms"];
const toolbar = (collapsed: boolean) => [
  `transition:height on .reader-bottom-actions${collapsed ? ".collapsed" : ""} for 200ms`,
  "transition:height on .reader-bottom-actions__row for 200ms",
  "transition:opacity on .reader-bottom-actions__row for 200ms",
];
// The desktop header's quiet controls take a fill once the article scrolls.
const scrolledChrome = [
  "transition:background-color on .chrome-btn.chrome-btn--quiet for 220ms",
  "transition:background-color on .chrome-btn.chrome-btn--quiet for 220ms",
  "transition:background-color on .chrome-btn.chrome-btn--quiet.chrome-btn--original.has-tooltip for 220ms",
  "transition:background-color on .chrome-btn.chrome-btn--quiet.has-tooltip for 220ms",
  "transition:background-color on .chrome-btn.chrome-btn--quiet.has-tooltip for 220ms",
  "transition:color on .chrome-btn.chrome-btn--hold.has-tooltip for 220ms",
];
// Previous on the desktop header wakes once Next leaves the first Item.
const previousWakes = [
  "transition:color on .chrome-btn.chrome-btn--icon.chrome-btn--prev for 220ms",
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
async function openWalk(page: Page, width: number) {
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

for (const width of [390, 1280]) {
  const phone = width < 724;

  test(`at ${width}px a key opens, scrolls, goes Next and closes the reader in place`, async ({
    page,
  }) => {
    const { step, holdClose } = await openWalk(page, width);

    await step(() => page.keyboard.press("Enter"));
    await expect(title(page)).toHaveText("Image article");
    await expect.poll(() => moving(page)).toEqual([]);

    for (const [key, scrolled] of [
      ["PageDown", true],
      ["Home", false],
      [" ", true],
    ] as const) {
      await step(() => page.keyboard.press(key));
      if (scrolled) await expect(header(page)).toHaveAttribute("data-scrolled");
      else await expect(header(page)).not.toHaveAttribute("data-scrolled");
      if (phone)
        await expect(bottomBar(page)).toHaveClass(
          scrolled ? /collapsed/ : /^reader-bottom-actions$/,
        );
      await expect
        .poll(() => moving(page))
        .toEqual(list(crossfade, progress, phone ? [] : scrolledChrome));
    }

    await step(() => page.keyboard.press("j"));
    await expect(title(page)).toHaveText("Other article");
    await expect(header(page)).not.toHaveAttribute("data-scrolled");
    if (phone) await expect(bottomBar(page)).not.toHaveClass(/collapsed/);
    await expect
      .poll(() => moving(page))
      .toEqual(
        list(
          crossfade,
          progress,
          phone ? [] : [...scrolledChrome, ...previousWakes],
        ),
      );

    await holdClose();
    await step(() => page.keyboard.press("Escape"));
    await expect(reader(page)).toHaveClass(/closing/);
    await expect.poll(() => moving(page)).toEqual([]);
  });
}
