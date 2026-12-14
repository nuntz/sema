import { phoneViewportMaxWidth } from "../src/viewport";
import {
  animationsFinished,
  animationTimeline,
  seekAnimations,
  startedAnimations,
} from "./animations";
import { clickCellTitle, openGrid } from "./grid-fixture";
import { itemCounts, stubGridAPI } from "./grid-header";
import { expect, type Page, test } from "./test";
import { landscapePhone } from "./touch";
import { logPlayerStates, seekPlayer, stubYouTube } from "./youtube-stub";

const stage = (page: Page) => page.locator(".video-stage");
const docked = (page: Page) => page.locator('.video-stage[data-mode="dock"]');
const player = (page: Page) => page.locator(".video-stage iframe");

function behaviour(page: Page) {
  const events: string[] = [];
  page.on("request", (request) => {
    if (request.method() === "POST" && request.url().includes("/api/"))
      events.push(request.postData() || "");
  });
  return events;
}

async function dockFromPeek(page: Page) {
  await page.keyboard.press("i");
  await expect(player(page)).toHaveAttribute("data-state", "1");
  await page.keyboard.press("Escape");
  await expect(docked(page)).toBeVisible();
}

for (const width of [390, 1280]) {
  test(`a dismissed Peek keeps playing in the Dock at ${width}px`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 844 });
    await stubYouTube(page);
    const { cell } = await openGrid(page, "youtube");
    await page.keyboard.press("i");
    await expect(player(page)).toHaveAttribute("data-state", "1");
    const original = await player(page).elementHandle();
    await page.locator(".video-scrim").click({ position: { x: 4, y: 4 } });
    await expect(docked(page)).toBeVisible();
    await expect(page.locator(".video-peek")).toHaveCount(0);
    await expect
      .poll(() =>
        player(page).evaluate((el, previous) => el === previous, original),
      )
      .toBe(true);
    await expect(
      page.getByRole("region", { name: "Docked video: Image article" }),
    ).toBeVisible();
    await expect(cell).not.toHaveClass(/is-read/);
    // Measured once the Peek-to-Dock transition settles. The gaps alone can't
    // tell: at 1280px the right gap closes 20px while the width closes 960px,
    // so the gaps round to their final values while the width is still
    // shrinking (#62). Wait for the FLIP to finish before reading the box.
    await animationsFinished(docked(page));
    const gap = width >= phoneViewportMaxWidth ? 20 : 12;
    await expect
      .poll(async () => {
        const box = await docked(page).boundingBox();
        return box
          ? [
              Math.round(width - box.x - box.width),
              Math.round(844 - box.y - box.height),
            ]
          : [];
      })
      .toEqual([gap, gap]);
    // biome-ignore lint/plugin: animationsFinished above waits out the FLIP, and the gaps' poll then sees the final box.
    const box = await docked(page).boundingBox();
    expect(box?.width).toBeLessThanOrEqual(
      width >= phoneViewportMaxWidth ? 320 : width * 0.5,
    );
    await page.screenshot({ path: `/tmp/sema-dock-grid-${width}.png` });
    // The Dock is not an Overlay: grid keys still work beside it.
    await page.keyboard.press("i");
    await expect(page.locator(".video-peek")).toBeVisible();
    await page.screenshot({ path: `/tmp/sema-dock-expand-${width}.png` });
  });
}

// A pointer fades the video Peek's scrim in as the Peek opens, and Docking
// fades it out below the stage as the stage moves to the corner; a key opens
// and Docks in place, scrim and stage alike (input-modality.ts). Each step
// holds the animation timeline, so its polls read the first frame of whatever
// it started, and a fade or move that ran would hold there.
test("the video Peek's scrim and stage move for a pointer, not a key", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 844 });
  await stubYouTube(page);
  await openGrid(page, "youtube");
  const scrim = page.locator(".video-scrim");
  const hold = await animationTimeline(page);
  const scrimStyle = () =>
    scrim.evaluate((element) => {
      const style = getComputedStyle(element);
      return { opacity: style.opacity, zIndex: style.zIndex };
    });
  const opacity = async () => (await scrimStyle()).opacity;
  // The Dock sits 20px off the right edge; a Peek spans the window.
  const rightGap = () =>
    stage(page).evaluate((element) => {
      const box = element.getBoundingClientRect();
      return Math.round(window.innerWidth - box.right);
    });

  const layer = page.locator(".video-layer");
  await hold(true);
  await page.keyboard.press("i");
  await expect(page.locator(".video-peek")).toBeVisible();
  await expect.poll(() => startedAnimations(layer)).toEqual([]);
  await expect.poll(opacity).toBe("1");
  await expect(player(page)).toHaveAttribute("data-state", "1");
  await page.keyboard.press("Escape");
  await expect(docked(page)).toBeVisible();
  await expect.poll(() => startedAnimations(layer)).toEqual([]);
  await expect.poll(opacity).toBe("0");
  await expect.poll(rightGap).toBe(20);

  await docked(page).getByRole("button", { name: "Expand the Dock" }).click();
  await expect(page.locator(".video-peek")).toBeVisible();
  await expect.poll(opacity).toBe("0");
  await expect.poll(rightGap).toBe(20);
  await hold(false);
  await animationsFinished(page.locator(".video-layer"), { subtree: true });
  await expect.poll(opacity).toBe("1");
  await expect.poll(rightGap).toBe(0);

  await hold(true);
  await scrim.click({ position: { x: 4, y: 4 } });
  await expect(docked(page)).toBeVisible();
  // Still covering the page, but already below the stage on its way out.
  await expect.poll(scrimStyle).toEqual({ opacity: "1", zIndex: "64" });
  await expect.poll(rightGap).toBe(0);
  await hold(false);
  await animationsFinished(page.locator(".video-layer"), { subtree: true });
  await expect.poll(opacity).toBe("0");
  await expect.poll(rightGap).toBe(20);
});

// A pointer grows the video Peek, stage and strip, from its cell's image, as
// the image Peek grows; a key opens it in place, as the test above shows. The
// grow transforms the stage, so the iframe never moves (ADR 0003, #135). With
// the timeline held, the stage paints at the cell for as long as the polls run.
test("a pointer grows the video Peek from its cell", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 844 });
  await stubYouTube(page);
  const { cell } = await openGrid(page, "youtube");
  const layer = page.locator(".video-layer");
  const hold = await animationTimeline(page);
  // The stage's painted box against the cell's image, which the grow starts
  // from.
  const offCell = () =>
    page.evaluate(() => {
      const stage = document.querySelector(".video-stage");
      const origin = document.querySelector('[data-item-id="peek"] img');
      if (!stage || !origin) return "missing the stage or the cell's image";
      const box = stage.getBoundingClientRect();
      const from = origin.getBoundingClientRect();
      return [
        box.left - from.left,
        box.top - from.top,
        box.width - from.width,
        box.height - from.height,
      ].map((value) => Math.round(value) || 0);
    });
  // How far the stage's painted box sits from its laid-out one.
  const offFinal = () =>
    stage(page).evaluate((element) => {
      const box = element.getBoundingClientRect();
      const laidOut = element as HTMLElement;
      return [
        box.left - laidOut.offsetLeft,
        box.top - laidOut.offsetTop,
        box.width - laidOut.offsetWidth,
        box.height - laidOut.offsetHeight,
      ].map((value) => Math.round(value) || 0);
    });

  await hold(true);
  await cell.getByRole("button", { name: /^Play / }).click();
  await expect(page.locator(".video-peek")).toBeVisible();
  await expect
    .poll(() => startedAnimations(layer, { durations: true }))
    .toEqual([
      "animate() on .video-stage for 180ms",
      "transition:opacity on .video-scrim for 180ms",
    ]);
  await expect.poll(offCell).toEqual([0, 0, 0, 0]);
  await hold(false);
  await animationsFinished(layer, { subtree: true });
  await expect.poll(offFinal).toEqual([0, 0, 0, 0]);
});

// The Dock moves in 220ms each way, inside DESIGN's 90–220ms (#135). The held
// timeline keeps each step's motion listed while the polls read it.
test("the Dock's move runs 220ms for a pointer", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 844 });
  await stubYouTube(page);
  await openGrid(page, "youtube");
  const layer = page.locator(".video-layer");
  const hold = await animationTimeline(page);
  const started = () => startedAnimations(layer, { durations: true });
  await page.keyboard.press("i");
  await expect(player(page)).toHaveAttribute("data-state", "1");

  await hold(true);
  await page.locator(".video-scrim").click({ position: { x: 4, y: 4 } });
  await expect(docked(page)).toBeVisible();
  await expect
    .poll(started)
    .toEqual([
      "animate() on .video-stage for 220ms",
      "transition:opacity on .video-scrim for 180ms",
    ]);
  await hold(false);
  await animationsFinished(layer, { subtree: true });

  await hold(true);
  await docked(page).getByRole("button", { name: "Expand the Dock" }).click();
  await expect(page.locator(".video-peek")).toBeVisible();
  await expect
    .poll(started)
    .toEqual([
      "animate() on .video-stage for 220ms",
      "transition:opacity on .video-scrim for 180ms",
    ]);
  await hold(false);
});

// Docking and Expanding reverse from where the stage is: halfway through a
// Dock, Expand starts its move from that frame, and halfway back, Close Docks
// from there. Each FLIP once measured its end with the move it reversed still
// applied, so the stage jumped about 90px in one frame (#220). With the
// timeline held, the stage paints the reversal's first frame while the polls
// read it.
for (const width of [390, 1280]) {
  test(`reversing a Dock or an Expand halfway moves on from where the stage is at ${width}px`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 844 });
    await stubYouTube(page);
    await openGrid(page, "youtube");
    const layer = page.locator(".video-layer");
    const hold = await animationTimeline(page);
    const painted = () =>
      stage(page).evaluate((element) => {
        const box = element.getBoundingClientRect();
        return [box.left, box.top, box.width, box.height];
      });
    // How far the stage's painted box sits from its laid-out one.
    const offFinal = () =>
      stage(page).evaluate((element) => {
        const box = element.getBoundingClientRect();
        const laidOut = element as HTMLElement;
        return [
          box.left - laidOut.offsetLeft,
          box.top - laidOut.offsetTop,
          box.width - laidOut.offsetWidth,
          box.height - laidOut.offsetHeight,
        ].map((value) => Math.round(value) || 0);
      });
    // Within 10px of where the stage painted before the reversal.
    const jumpFrom = (before: number[]) => async () =>
      (await painted()).map(
        (value, index) => Math.abs(value - before[index]) <= 10,
      );
    await page.keyboard.press("i");
    await expect(player(page)).toHaveAttribute("data-state", "1");

    await hold(true);
    await page.getByRole("button", { name: "Close Peek" }).click();
    await expect(docked(page)).toBeVisible();
    await seekAnimations(layer, 0.5);
    const midDock = await painted();
    // Halfway, the stage is neither the Peek nor the Dock.
    await expect.poll(offFinal).not.toEqual([0, 0, 0, 0]);
    await docked(page).getByRole("button", { name: "Expand the Dock" }).click();
    await expect(page.locator(".video-peek")).toBeVisible();
    await expect.poll(jumpFrom(midDock)).toEqual([true, true, true, true]);

    await seekAnimations(layer, 0.5);
    const midExpand = await painted();
    await expect.poll(offFinal).not.toEqual([0, 0, 0, 0]);
    await page.getByRole("button", { name: "Close Peek" }).click();
    await expect(docked(page)).toBeVisible();
    await expect.poll(jumpFrom(midExpand)).toEqual([true, true, true, true]);
    await hold(false);
    // The stage alone: Close's Tooltip, under the pointer, fades in for longer
    // than a poll waits under SEMA_E2E_STRESS=animation.
    await animationsFinished(stage(page));
    await expect.poll(offFinal).toEqual([0, 0, 0, 0]);
  });
}

test("the Cursor draws no ring under a Peek, and does beside the Dock", async ({
  page,
}) => {
  await stubYouTube(page);
  const { cell } = await openGrid(page, "youtube");
  const ring = () => cell.evaluate((el) => getComputedStyle(el).outlineStyle);
  await page.keyboard.press("i");
  await expect(player(page)).toHaveAttribute("data-state", "1");
  await expect(cell).toHaveClass(/focused/);
  await expect.poll(ring).toBe("none");
  await page.keyboard.press("Escape");
  await expect(docked(page)).toBeVisible();
  await expect.poll(ring).toBe("solid");
});

test("a paused Peek closes without a Dock", async ({ page }) => {
  await stubYouTube(page, { controls: true });
  await openGrid(page, "youtube");
  await page.keyboard.press("i");
  await page
    .frameLocator(".video-stage iframe")
    .getByRole("button", { name: "Pause" })
    .click();
  await expect(player(page)).toHaveAttribute("data-state", "2");
  await page.keyboard.press("Escape");
  await expect(stage(page)).toHaveCount(0);
});

// A paused video Peek closed by a pointer or a finger flies back to its cell
// in 140ms, as the image Peek does, where it once vanished at once; a key
// closes it in place (#220). A playing one still Docks, as the tests above
// show. With the timeline held, the fly-back stays listed, and a key's close
// that moved anything would still be on screen.
async function closePausedPeek(page: Page, input: "mouse" | "key" | "touch") {
  const { cell } = await openGrid(page, "youtube");
  const layer = page.locator(".video-layer");
  const hold = await animationTimeline(page);
  // The stage's painted box against the cell's image it flies back to.
  const offCell = () =>
    page.evaluate(() => {
      const stage = document.querySelector(".video-stage");
      const origin = document.querySelector('[data-item-id="peek"] img');
      if (!stage || !origin) return "missing the stage or the cell's image";
      const box = stage.getBoundingClientRect();
      const to = origin.getBoundingClientRect();
      return [
        box.left - to.left,
        box.top - to.top,
        box.width - to.width,
        box.height - to.height,
      ].map((value) => Math.abs(Math.round(value)) <= 2);
    });
  await page.keyboard.press("i");
  await expect(player(page)).toHaveAttribute("data-state", "1");
  await page.keyboard.press(" ");
  await expect(player(page)).toHaveAttribute("data-state", "2");
  await animationsFinished(stage(page));

  await hold(true);
  const close = page.getByRole("button", { name: "Close Peek" });
  if (input === "key") {
    await page.keyboard.press("Escape");
    await expect(stage(page)).toHaveCount(0);
  } else {
    if (input === "touch") await close.tap();
    else await close.click();
    await expect
      .poll(() =>
        // A pointer on Close shows its Tooltip, which moves nothing (#219).
        startedAnimations(layer, {
          durations: true,
          except: [".tooltip-bubble"],
        }),
      )
      .toEqual([
        "animate() on .video-scrim for 140ms",
        "animate() on .video-stage for 140ms",
      ]);
    await expect(docked(page)).toHaveCount(0);
    await seekAnimations(layer, 0.99);
    await expect.poll(offCell).toEqual([true, true, true, true]);
    await hold(false);
    await expect(stage(page)).toHaveCount(0);
  }
  await hold(false);
  await expect(cell.locator(".cell-main")).toBeFocused();
}

for (const input of ["mouse", "key"] as const)
  test(`a paused video Peek closed by ${input === "key" ? "a key goes in place" : "a pointer flies back to its cell"}`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 844 });
    await stubYouTube(page);
    await closePausedPeek(page, input);
  });

test.describe("on a phone's touch screen", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true });

  test("a paused video Peek closed by a finger flies back to its cell", async ({
    page,
  }) => {
    await stubYouTube(page);
    await closePausedPeek(page, "touch");
  });
});

// A Peek Expanded from the Dock after its cell scrolled out of view has no
// cell in sight to fly back to, so a pointer's close fades it where it is
// (#220).
test("a paused video Peek Expanded after its cell scrolled away fades out in place", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 844 });
  await stubYouTube(page);
  const feeds = [
    {
      feed_id: "daily",
      title: "Daily",
      url: "https://example.com/feed",
      connector: "rss",
      tags: [],
      item_count: 60,
    },
  ];
  const item = (index: number) => ({
    item_id: index ? `filler-${index}` : "peek",
    feed_id: "daily",
    feed_title: "Daily",
    connector: "rss",
    url: index
      ? `https://example.com/${index}`
      : "https://youtu.be/dQw4w9WgXcQ",
    title: index ? `Filler ${index}` : "Image article",
    summary: "An Item",
    published_ts: "2026-09-07T12:00:00Z",
    fetched_ts: "2026-09-07T12:00:00Z",
    has_body: false,
    media_url: "/media/e2e/lightbox-images/1.svg",
    media_type: "image",
    media_w: 1600,
    media_h: 1000,
    extract_quality: 0.8,
    score: 0.9 - index / 100,
    size: "M",
    read: false,
    signal: 0,
    hearted: false,
  });
  await stubGridAPI(page, {
    feeds: () => feeds,
    counts: () => itemCounts(feeds),
    items: () => Array.from({ length: 60 }, (_, index) => item(index)),
  });
  await page.goto("/");
  const cell = page.locator('[data-item-id="peek"]');
  await cell.getByRole("button", { name: "Play Image article" }).click();
  await expect(player(page)).toHaveAttribute("data-state", "1");
  await page.keyboard.press("Escape");
  await expect(docked(page)).toBeVisible();
  // Just out of view above the window, where the grid keeps it mounted.
  await page.locator(".grid-scroll").evaluate((element) => {
    const image = document.querySelector('[data-item-id="peek"] img');
    element.scrollTop += (image?.getBoundingClientRect().bottom ?? 0) + 40;
  });
  await expect
    .poll(() =>
      cell.locator("img").evaluate((image) => {
        const box = image.getBoundingClientRect();
        return image.isConnected && box.bottom < 0;
      }),
    )
    .toBe(true);
  await page.keyboard.press("d");
  await expect(page.locator(".video-peek")).toBeVisible();
  await page.keyboard.press(" ");
  await expect(player(page)).toHaveAttribute("data-state", "2");
  await animationsFinished(stage(page));
  const layer = page.locator(".video-layer");
  const hold = await animationTimeline(page);
  await hold(true);
  await page.locator(".video-scrim").click({ position: { x: 4, y: 4 } });
  await expect
    .poll(() =>
      startedAnimations(layer, {
        frames: "opacity",
        except: [".tooltip-bubble"],
      }),
    )
    .toEqual([
      "animate() on .video-scrim opacity 1 → 0",
      "animate() on .video-stage opacity 1 → 0",
    ]);
  await hold(false);
  await expect(stage(page)).toHaveCount(0);
});

test("Peeking or Expanding the Docked Item reuses its player without another Play", async ({
  page,
}) => {
  await stubYouTube(page);
  const events = behaviour(page);
  await openGrid(page, "youtube");
  await dockFromPeek(page);
  const original = await player(page).elementHandle();
  await page.getByRole("button", { name: "Expand the Dock" }).click();
  await expect(page.locator(".video-peek")).toBeFocused();
  await expect(stage(page)).toHaveAttribute("data-mode", "peek");
  await page.keyboard.press("Escape");
  await expect(docked(page)).toBeVisible();
  await page.keyboard.press("i");
  await expect(stage(page)).toHaveAttribute("data-mode", "peek");
  await expect
    .poll(() =>
      player(page).evaluate((el, previous) => el === previous, original),
    )
    .toBe(true);
  await expect
    .poll(() => events.join(" "), { timeout: 10_000 })
    .toContain('"clicked_through":true');
  expect(events.join(" ").match(/clicked_through/g)).toHaveLength(1);
});

test("Playing another Video Item replaces the Dock", async ({ page }) => {
  await stubYouTube(page);
  const { cell } = await openGrid(page, "youtube", false, "M", {
    second: true,
  });
  await dockFromPeek(page);
  await page
    .locator('[data-item-id="other"]')
    .getByRole("button", { name: /^Play / })
    .click();
  await expect(stage(page)).toHaveAttribute("data-mode", "peek");
  await expect(page.locator(".video-peek")).toHaveAttribute(
    "aria-label",
    "Other image",
  );
  await expect(player(page)).toHaveCount(1);
  // The replacing Play mounts a fresh player, which Docks on Escape only once
  // it plays; a dismissed Peek that hasn't started ends without a Dock (#68).
  await expect(player(page)).toHaveAttribute("data-state", "1");
  await page.keyboard.press("Escape");
  await expect(
    page.getByRole("region", { name: "Docked video: Other image" }),
  ).toBeVisible();
  await expect(cell).toBeVisible();
});

// The Dark Frame Rule: the video Peek's scrim and the Dock are the same dark
// in either theme, hover wash and glyphs included (#129).
test("the video Peek's scrim and the Dock stay dark in the light theme", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 844 });
  await page.emulateMedia({ colorScheme: "light" });
  await stubYouTube(page);
  await openGrid(page, "youtube");
  const colour = (
    selector: string,
    property: "backgroundColor" | "borderTopColor" | "color",
  ) =>
    page
      .locator(selector)
      .first()
      .evaluate((element, name) => getComputedStyle(element)[name], property);
  const scrim = () => colour(".video-scrim", "backgroundColor");
  await page.keyboard.press("i");
  await expect(player(page)).toHaveAttribute("data-state", "1");
  expect(await scrim()).toBe("rgb(6, 7, 8)");
  await page.emulateMedia({ colorScheme: "dark" });
  expect(await scrim()).toBe("rgb(6, 7, 8)");

  await page.emulateMedia({ colorScheme: "light" });
  await page.keyboard.press("Escape");
  await expect(docked(page)).toBeVisible();
  await animationsFinished(docked(page));
  await page.locator(".video-dock-action").last().hover();
  const dock = async () => ({
    surface: await colour('.video-stage[data-mode="dock"]', "backgroundColor"),
    border: await colour('.video-stage[data-mode="dock"]', "borderTopColor"),
    text: await colour(".video-dock-strip", "color"),
    hover: await colour(".video-dock-action:hover", "backgroundColor"),
    glyph: await colour(".video-dock-action:hover svg", "color"),
    restingGlyph: await colour(".video-dock-action:not(:hover) svg", "color"),
  });
  const dark = {
    surface: "rgb(23, 24, 26)",
    border: "rgb(28, 29, 31)",
    text: "rgb(199, 204, 211)",
    hover: "rgba(255, 255, 255, 0.1)",
    glyph: "rgb(244, 242, 238)",
    restingGlyph: "rgb(168, 174, 182)",
  };
  expect(await dock()).toEqual(dark);
  await page.emulateMedia({ colorScheme: "dark" });
  expect(await dock()).toEqual(dark);
});

test("Close ends the Dock, and focus goes to the Cursor's cell", async ({
  page,
}) => {
  await stubYouTube(page);
  await openGrid(page, "youtube", false, "M", { second: true });
  await dockFromPeek(page);
  // The Cursor moves off the Peeked cell, so focus can't land there by chance.
  await page.keyboard.press("l");
  const other = page.locator('[data-item-id="other"] .cell-main');
  await expect(other).toBeFocused();
  await page.getByRole("button", { name: "Close the Dock" }).click();
  await expect(stage(page)).toHaveCount(0);
  await expect(other).toBeFocused();
});

test("the keymap lists the video Peek's and the Dock's keys", async ({
  page,
}) => {
  await openGrid(page, "youtube");
  await page.keyboard.press("?");
  const video = page
    .getByRole("dialog", { name: "Keyboard", exact: true })
    .getByRole("region", { name: "Video", exact: true });
  await expect(video.locator(".key-row")).toHaveText([
    "oFlip the video Peek to its reader",
    "SpacePause / resume the video Peek · the reader's video while it's in view",
    "dExpand the Dock",
    "Shift+DClose the Dock",
  ]);
});

test("d beside the Dock Expands it to the Peek, on the same player", async ({
  page,
}) => {
  await stubYouTube(page);
  await openGrid(page, "youtube");
  await dockFromPeek(page);
  const original = await player(page).elementHandle();
  await page.keyboard.press("d");
  await expect(stage(page)).toHaveAttribute("data-mode", "peek");
  await expect(page.locator(".video-peek")).toBeFocused();
  await expect
    .poll(() =>
      player(page).evaluate((el, previous) => el === previous, original),
    )
    .toBe(true);
});

test("Shift+D ends the Dock, and focus leaves its strip for the Cursor's cell", async ({
  page,
}) => {
  await stubYouTube(page);
  const { cell } = await openGrid(page, "youtube");
  await dockFromPeek(page);
  await page.getByRole("button", { name: "Expand the Dock" }).focus();
  await page.keyboard.press("Shift+D");
  await expect(stage(page)).toHaveCount(0);
  await expect(cell.locator(".cell-main")).toBeFocused();
});

test("Shift+D beside a reader ends the Dock, and focus goes to the reader", async ({
  page,
}) => {
  await stubYouTube(page);
  await openGrid(page, "youtube", false, "M", { second: true });
  await dockFromPeek(page);
  await clickCellTitle(page.locator('[data-item-id="other"]'));
  const reader = page.locator(".reader");
  await expect(reader).toHaveAttribute("aria-label", "Other image");
  await expect(docked(page)).toBeVisible();
  await page.getByRole("button", { name: "Close the Dock" }).focus();
  await page.keyboard.press("Shift+D");
  await expect(stage(page)).toHaveCount(0);
  await expect(reader).toHaveAttribute("aria-label", "Other image");
  await expect(page.locator(".reader-scroll")).toBeFocused();
});

test("d beside another Item's reader Expands into the Docked Item's reader", async ({
  page,
}) => {
  await stubYouTube(page);
  await openGrid(page, "youtube", false, "M", { second: true });
  await dockFromPeek(page);
  await clickCellTitle(page.locator('[data-item-id="other"]'));
  const reader = page.locator(".reader");
  await expect(reader).toHaveAttribute("aria-label", "Other image");
  await page.keyboard.press("d");
  await expect(reader).toHaveAttribute("aria-label", "Image article");
  await expect(stage(page)).toHaveCount(0);
  await expect(page.locator(".reader iframe")).toHaveAttribute(
    "data-seconds",
    "87",
  );
  await expect(page.locator(".reader-scroll")).toBeFocused();
});

test("Expand beside another Item's reader puts focus in the reader", async ({
  page,
}) => {
  await stubYouTube(page);
  await openGrid(page, "youtube", false, "M", { second: true });
  await dockFromPeek(page);
  await clickCellTitle(page.locator('[data-item-id="other"]'));
  const reader = page.locator(".reader");
  await expect(reader).toHaveAttribute("aria-label", "Other image");
  await page.getByRole("button", { name: "Expand the Dock" }).click();
  await expect(reader).toHaveAttribute("aria-label", "Image article");
  await expect(stage(page)).toHaveCount(0);
  await expect(page.locator(".reader-scroll")).toBeFocused();
});

// Close by pointer fades the Dock out; a key closes it at once (#135). With the
// timeline held, a fade that started keeps the Dock on the page, so the Dock a
// key closed being gone shows that nothing started.
test("Close fades the Dock out for a pointer, and a key closes it at once", async ({
  page,
}) => {
  await stubYouTube(page);
  const { cell } = await openGrid(page, "youtube");
  const hold = await animationTimeline(page);
  const close = page.getByRole("button", { name: "Close the Dock" });
  await dockFromPeek(page);
  await hold(true);
  await close.click();
  await expect
    .poll(() =>
      // The pointer on Close shows its Tooltip, which moves nothing (#219).
      startedAnimations(page.locator(".video-layer"), {
        durations: true,
        except: [".tooltip-bubble"],
      }),
    )
    .toEqual(["animate() on .video-stage for 140ms"]);
  await expect(docked(page)).toBeVisible();
  await hold(false);
  await expect(stage(page)).toHaveCount(0);
  // The fade ends the Dock, and focus still comes back once it goes (#134).
  await expect(cell.locator(".cell-main")).toBeFocused();

  // A key is the input, not a particular key: Enter on Close and Shift+D.
  for (const key of ["Enter", "Shift+D"]) {
    await dockFromPeek(page);
    await hold(true);
    if (key === "Enter") await close.focus();
    await page.keyboard.press(key);
    await expect(stage(page)).toHaveCount(0);
    await hold(false);
  }
});

test("a reader closing on a playing lead Docks it at its position, and Expand resumes the reader", async ({
  page,
}) => {
  await stubYouTube(page);
  const { cell } = await openGrid(page, "youtube");
  await clickCellTitle(cell);
  await page.keyboard.press("i");
  const lead = page.locator(".reader .video-embed iframe");
  await expect(lead).toHaveAttribute("data-state", "1");
  await page.keyboard.press("Escape");
  await expect(page.locator(".reader")).toHaveCount(0);
  await expect(docked(page)).toBeVisible();
  await expect(player(page)).toHaveAttribute("data-seconds", "87");
  await page.getByRole("button", { name: "Expand the Dock" }).click();
  await expect(stage(page)).toHaveCount(0);
  await expect(page.locator(".reader iframe")).toHaveAttribute(
    "data-seconds",
    "87",
  );
});

test("a reader moving to the next Item Docks its playing lead", async ({
  page,
}) => {
  await stubYouTube(page);
  await openGrid(page, "youtube", false, "M", { second: "article" });
  await clickCellTitle(page.locator('[data-item-id="peek"]'));
  await page.keyboard.press("i");
  await expect(page.locator(".reader iframe")).toHaveAttribute(
    "data-state",
    "1",
  );
  await page.keyboard.press("n");
  await expect(page.locator(".reader")).toHaveAttribute(
    "aria-label",
    "Other article",
  );
  await expect(
    page.getByRole("region", { name: "Docked video: Image article" }),
  ).toBeVisible();
});

test("Playing in the reader stops the Dock", async ({ page }) => {
  await stubYouTube(page);
  await openGrid(page, "youtube", false, "M", { second: true });
  await dockFromPeek(page);
  await clickCellTitle(page.locator('[data-item-id="other"]'));
  await expect(page.locator(".reader")).toHaveAttribute(
    "aria-label",
    "Other image",
  );
  await expect(docked(page)).toBeVisible();
  await page.keyboard.press("i");
  await expect(page.locator(".reader iframe")).toHaveCount(1);
  await expect(stage(page)).toHaveCount(0);
});

test("on a phone the Dock rides above the reader toolbar and Expands into the reader", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await stubYouTube(page);
  await openGrid(page, "youtube", false, "M", { second: "article" });
  await dockFromPeek(page);
  await clickCellTitle(page.locator('[data-item-id="other"]'));
  await expect(page.locator(".reader")).toHaveAttribute(
    "aria-label",
    "Other article",
  );
  const toolbar = page.locator(".reader-bottom-actions");
  await expect(toolbar).toBeVisible();
  await expect
    .poll(async () => {
      const dock = await docked(page).boundingBox();
      const bar = await toolbar.boundingBox();
      return dock && bar ? Math.round(bar.y - (dock.y + dock.height)) : -1;
    })
    .toBe(12);
  await page.screenshot({ path: "/tmp/sema-dock-reader-390.png" });
  await page.getByRole("button", { name: "Expand the Dock" }).click();
  await expect(page.locator(".reader")).toHaveAttribute(
    "aria-label",
    "Image article",
  );
  await expect(page.locator(".reader iframe")).toHaveAttribute(
    "data-state",
    "1",
  );
  await expect(stage(page)).toHaveCount(0);
});

test("on a phone the Dock's buttons take a 44px touch and leave the video its taps", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await stubYouTube(page);
  await openGrid(page, "youtube", false, "M");
  await dockFromPeek(page);
  // Measure the settled Dock, not the Peek shrinking into it.
  await animationsFinished(page.locator("html"), { subtree: true });

  const hits = await page.evaluate(() => {
    const owner = (x: number, y: number) => {
      const hit = document.elementFromPoint(x, y);
      return (
        hit?.closest("button")?.getAttribute("aria-label") ??
        hit?.tagName.toLowerCase() ??
        ""
      );
    };
    const buttons = [
      ...document.querySelectorAll<HTMLElement>(".video-dock-action"),
    ];
    const strip = document
      .querySelector(".video-dock-strip")
      ?.getBoundingClientRect();
    return {
      // Every point within 21px of a button's centre lands on that button.
      targets: buttons.map((button) => {
        const box = button.getBoundingClientRect();
        const x = box.left + box.width / 2;
        const y = box.top + box.height / 2;
        return [
          owner(x - 21, y),
          owner(x + 21, y),
          owner(x, y - 21),
          owner(x, y + 21),
        ];
      }),
      labels: buttons.map((button) => button.getAttribute("aria-label")),
      belowStrip: strip
        ? owner(strip.left + strip.width / 2, strip.bottom + 2)
        : "",
    };
  });
  expect(hits.labels).toEqual(["Expand the Dock", "Close the Dock"]);
  hits.targets.forEach((points, index) => {
    expect(points).toEqual(Array(4).fill(hits.labels[index]));
  });
  expect(hits.belowStrip).toBe("iframe");
});

test("other Overlays cover the Dock, leaving it dimmed and inert", async ({
  page,
}) => {
  await stubYouTube(page);
  await openGrid(page, "youtube");
  await dockFromPeek(page);
  await page.locator('[data-item-id="peek"] .cell-main').focus();
  await page.keyboard.press("Shift+F10");
  await expect(page.locator(".action-sheet-layer")).toBeVisible();
  await expect(docked(page)).toHaveClass(/is-covered/);
  await expect
    .poll(() => docked(page).evaluate((el) => (el as HTMLElement).inert))
    .toBe(true);
  await page.keyboard.press("Escape");
  await expect(docked(page)).not.toHaveClass(/is-covered/);
});

// The Dock stays under Similar, which covers it as every sheet and drawer
// does, and Similar coming and going leaves it playing in its place (#147
// D16, #151).
for (const width of [390, 1280])
  test(`Similar opens and closes over the Dock at ${width}px, which keeps playing in place`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 844 });
    await stubYouTube(page);
    await openGrid(page, "youtube");
    await dockFromPeek(page);
    await animationsFinished(docked(page));
    const original = await player(page).elementHandle();
    const place = () =>
      docked(page).evaluate((element) => {
        const rect = element.getBoundingClientRect();
        return [rect.x, rect.y, rect.width, rect.height].map(Math.round);
      });
    const before = await place();

    await page.keyboard.press("r");
    const similar = page.getByRole("dialog", {
      name: "Similar to Image article",
    });
    await expect(similar).toBeVisible();
    await expect(docked(page)).toHaveClass(/is-covered/);
    await similar.getByRole("button", { name: "Close Similar" }).click();
    await expect(similar).toHaveCount(0);
    await expect(docked(page)).not.toHaveClass(/is-covered/);

    await expect
      .poll(() =>
        player(page).evaluate((el, previous) => el === previous, original),
      )
      .toBe(true);
    await expect(player(page)).toHaveAttribute("data-state", "1");
    await expect.poll(place).toEqual(before);
  });

test("Docked playback earns dwell from zero after a Peek", async ({ page }) => {
  await page.clock.install();
  await stubYouTube(page);
  const events = behaviour(page);
  await openGrid(page, "youtube");
  await dockFromPeek(page);
  await page.clock.runFor(31_000);
  await page.clock.runFor(6_000);
  await expect
    .poll(() => events.join(" "), { timeout: 10_000 })
    .toMatch(/"dwell_ms":3\d{4}/);
});

test("leaving the Dock after using YouTube's controls returns the keyboard", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 844 });
  await stubYouTube(page, { controls: true });
  await openGrid(page, "youtube");
  await dockFromPeek(page);
  await player(page)
    .contentFrame()
    .getByRole("button", { name: "Mute" })
    .click();
  await page.mouse.move(10, 400);
  await expect
    .poll(() =>
      page.evaluate(() => document.activeElement?.tagName === "IFRAME"),
    )
    .toBe(false);
  await page.keyboard.press("i");
  await expect(stage(page)).toHaveAttribute("data-mode", "peek");
});

test("Enter on the Dock's buttons acts on the Dock, not the grid", async ({
  page,
}) => {
  await stubYouTube(page);
  await openGrid(page, "youtube");
  await dockFromPeek(page);
  await page.getByRole("button", { name: "Expand the Dock" }).focus();
  await page.keyboard.press("Enter");
  await expect(stage(page)).toHaveAttribute("data-mode", "peek");
  await page.keyboard.press("Escape");
  await expect(docked(page)).toBeVisible();
  await page.getByRole("button", { name: "Close the Dock" }).focus();
  await page.keyboard.press("Enter");
  await expect(stage(page)).toHaveCount(0);
  await expect(page.locator(".reader")).toHaveCount(0);
});

test("the Peek's modal dialog contains its player", async ({ page }) => {
  await stubYouTube(page);
  await openGrid(page, "youtube");
  await page.keyboard.press("i");
  // Named by the Item it plays, not by an action (#132).
  const dialog = page.getByRole("dialog", {
    name: "Image article",
    exact: true,
  });
  await expect(dialog).toHaveAttribute("aria-modal", "true");
  await expect(dialog.locator("iframe")).toHaveCount(1);
  await expect(player(page)).toHaveAttribute("data-state", "1");
  await page.keyboard.press("Escape");
  await expect(docked(page)).toBeVisible();
  await expect(page.getByRole("dialog")).toHaveCount(0);
});

test("signing out reports the Dock's dwell", async ({ page }) => {
  await page.clock.install();
  await stubYouTube(page);
  const events = behaviour(page);
  await openGrid(page, "youtube");
  await dockFromPeek(page);
  await page.clock.runFor(20_000);
  await page.getByRole("button", { name: "Settings" }).click();
  await page.getByRole("button", { name: "sign out" }).click();
  await expect
    .poll(() => events.join(" "), { timeout: 10_000 })
    .toMatch(/"dwell_ms":2\d{4}/);
});

test("the Dock keeps playing, uncovered, through Settings & Feeds", async ({
  page,
}) => {
  await stubYouTube(page);
  await openGrid(page, "youtube");
  await dockFromPeek(page);
  const original = await player(page).elementHandle();
  await page.getByRole("button", { name: "Settings" }).click();
  await expect(page.getByRole("button", { name: "sign out" })).toBeVisible();
  await expect(docked(page)).toBeVisible();
  await expect(docked(page)).not.toHaveClass(/is-covered/);
  await expect
    .poll(() => docked(page).evaluate((el) => (el as HTMLElement).inert))
    .toBe(false);
  await expect
    .poll(() =>
      player(page).evaluate((el, previous) => el === previous, original),
    )
    .toBe(true);
  await page.keyboard.press("Escape");
  await expect(page.locator('[data-item-id="peek"]')).toBeVisible();
  await expect
    .poll(() =>
      player(page).evaluate((el, previous) => el === previous, original),
    )
    .toBe(true);
  await expect(player(page)).toHaveAttribute("data-state", "1");
});

test("Expand from Settings & Feeds resumes a reader-born Dock in its reader", async ({
  page,
}) => {
  await stubYouTube(page);
  const { cell } = await openGrid(page, "youtube");
  await clickCellTitle(cell);
  await page.keyboard.press("i");
  await expect(page.locator(".reader iframe")).toHaveAttribute(
    "data-state",
    "1",
  );
  await page.keyboard.press("Escape");
  await expect(docked(page)).toBeVisible();
  await page.getByRole("button", { name: "Settings" }).click();
  await expect(page.getByRole("button", { name: "sign out" })).toBeVisible();
  await page.getByRole("button", { name: "Expand the Dock" }).click();
  await expect(page.getByRole("button", { name: "sign out" })).toHaveCount(0);
  await expect(page.locator(".reader iframe")).toHaveAttribute(
    "data-seconds",
    "87",
  );
  await expect(stage(page)).toHaveCount(0);
  await page.goBack();
  await expect(page.locator(".reader")).toHaveCount(0);
  await expect(cell).toBeVisible();
  await expect(page.getByRole("button", { name: "sign out" })).toHaveCount(0);
});

test("Expand from Settings & Feeds Peeks over the grid, and Flip opens the reader", async ({
  page,
}) => {
  await stubYouTube(page);
  await openGrid(page, "youtube");
  await dockFromPeek(page);
  const original = await player(page).elementHandle();
  await page.getByRole("button", { name: "Settings" }).click();
  await expect(page.getByRole("button", { name: "sign out" })).toBeVisible();
  await page.getByRole("button", { name: "Expand the Dock" }).click();
  await expect(page.locator(".video-peek")).toBeFocused();
  await expect(page.getByRole("button", { name: "sign out" })).toHaveCount(0);
  await expect
    .poll(() =>
      player(page).evaluate((el, previous) => el === previous, original),
    )
    .toBe(true);
  await page.keyboard.press("o");
  await expect(page.locator(".reader iframe")).toHaveAttribute(
    "data-seconds",
    "87",
  );
  await expect(stage(page)).toHaveCount(0);
});

test("Space pauses and resumes a Peek without another Play", async ({
  page,
}) => {
  await stubYouTube(page);
  const events = behaviour(page);
  await openGrid(page, "youtube");
  await page.keyboard.press("i");
  await expect(player(page)).toHaveAttribute("data-state", "1");
  await page.keyboard.press(" ");
  await expect(player(page)).toHaveAttribute("data-state", "2");
  await expect(stage(page)).toHaveAttribute("data-mode", "peek");
  await page.keyboard.press(" ");
  await expect(player(page)).toHaveAttribute("data-state", "1");
  await expect
    .poll(() => events.join(" "), { timeout: 10_000 })
    .toContain('"clicked_through":true');
  expect(events.join(" ").match(/clicked_through/g)).toHaveLength(1);
});

test("Space beside the Dock leaves its video playing", async ({ page }) => {
  await stubYouTube(page);
  await openGrid(page, "youtube");
  await dockFromPeek(page);
  await logPlayerStates(player(page));
  await page.keyboard.press(" ");
  await expect(docked(page)).toBeVisible();
  // A Space that reached the docked player logs its pause (2) before the
  // seek's buffering.
  await seekPlayer(player(page), 30);
  await expect(player(page)).toHaveAttribute("data-state-log", /^3,1(,|$)/);
  // Settled after the seek, the same player still pauses from its Peek.
  await page.getByRole("button", { name: "Expand the Dock" }).click();
  await expect(page.locator(".video-peek")).toBeFocused();
  await page.keyboard.press(" ");
  await expect(player(page)).toHaveAttribute("data-state", "2");
});

// A phone on its side gets the desktop layout, but touch, not width, sizes
// the Dock's buttons, and the screen's short height caps the Dock (#127).
test.describe("on a phone in landscape", () => {
  test.use({ viewport: landscapePhone, hasTouch: true });

  test("the Dock's buttons take a 44px touch", async ({ page }) => {
    await stubYouTube(page);
    await openGrid(page, "youtube", false, "M");
    await dockFromPeek(page);
    await animationsFinished(page.locator("html"), { subtree: true });
    await expect
      .poll(() =>
        page.locator(".video-dock-action").evaluateAll((buttons) =>
          buttons.map((button) => {
            const box = button.getBoundingClientRect();
            return Math.min(box.width, box.height) >= 44;
          }),
        ),
      )
      .toEqual([true, true]);
  });

  test("the Dock is no taller than 40% of the screen", async ({ page }) => {
    await stubYouTube(page);
    await openGrid(page, "youtube", false, "M");
    await dockFromPeek(page);
    await animationsFinished(docked(page));
    await expect
      .poll(() =>
        docked(page).evaluate((dock) => {
          const box = dock.getBoundingClientRect();
          return box.height > 0 && box.height <= innerHeight * 0.4;
        }),
      )
      .toBe(true);
    // Turned upright, the Dock takes the phone's 46% width where it is, on the
    // same player (ADR 0003).
    const original = await player(page).elementHandle();
    const landscapeWidth = await docked(page).evaluate(
      (dock) => dock.getBoundingClientRect().width,
    );
    await page.setViewportSize({
      width: landscapePhone.height,
      height: landscapePhone.width,
    });
    await expect
      .poll(() =>
        docked(page).evaluate(
          (dock, before) => dock.getBoundingClientRect().width < before,
          landscapeWidth,
        ),
      )
      .toBe(true);
    await expect
      .poll(() =>
        player(page).evaluate((el, previous) => el === previous, original),
      )
      .toBe(true);
  });
});

// The video Peek shows the Dock's strip too, holding the Item title, Flip and
// Close, so touch can Flip and a mouse needs no key (#133). The strip sits in
// the stage beside the player, which never moves (ADR 0003).
test.describe("on a phone's touch screen", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true });

  test("a tap on the Peek's Flip opens the reader at the playback position", async ({
    page,
  }) => {
    await stubYouTube(page);
    const { cell } = await openGrid(page, "youtube");
    await cell.getByRole("button", { name: "Play Image article" }).tap();
    await expect(player(page)).toHaveAttribute("data-state", "1");
    await page.getByRole("button", { name: "Flip to reader" }).tap();
    await expect(page.locator(".video-peek")).toHaveCount(0);
    await expect(page.locator(".reader iframe")).toHaveAttribute(
      "data-seconds",
      "87",
    );
  });
});

for (const playing of [true, false]) {
  test(`the Peek's Close ${playing ? "Docks a playing video on the same player" : "ends a paused video"}`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 844 });
    await stubYouTube(page, { controls: true });
    await openGrid(page, "youtube");
    await page.keyboard.press("i");
    await expect(player(page)).toHaveAttribute("data-state", "1");
    const original = await player(page).elementHandle();
    if (!playing) {
      await player(page)
        .contentFrame()
        .getByRole("button", { name: "Pause" })
        .click();
      await expect(player(page)).toHaveAttribute("data-state", "2");
    }
    await page.getByRole("button", { name: "Close Peek" }).click();
    await expect(page.locator(".video-peek")).toHaveCount(0);
    if (!playing) {
      await expect(stage(page)).toHaveCount(0);
      return;
    }
    await expect(docked(page)).toBeVisible();
    await expect
      .poll(() =>
        player(page).evaluate((el, previous) => el === previous, original),
      )
      .toBe(true);
  });
}

test("the Peek's strip is in its Tab loop, and Enter on Flip Flips", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 844 });
  await stubYouTube(page);
  await openGrid(page, "youtube");
  await page.keyboard.press("i");
  await expect(player(page)).toHaveAttribute("data-state", "1");
  await expect(page.locator(".video-peek")).toBeFocused();
  await page.keyboard.press("Tab");
  const flip = page.getByRole("button", { name: "Flip to reader" });
  await expect(flip).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(page.getByRole("button", { name: "Close Peek" })).toBeFocused();
  await page.keyboard.press("Shift+Tab");
  await expect(flip).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page.locator(".video-peek")).toHaveCount(0);
  await expect(page.locator(".reader iframe")).toHaveAttribute(
    "data-seconds",
    "87",
  );
});

// The Dock's title switches at the viewport's phone edge: hidden just below
// it, in the title face with a tooltip from it.
for (const width of [390, phoneViewportMaxWidth - 1]) {
  test(`a phone's Dock at ${width}px shows no title, and its region keeps the name`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 844 });
    await stubYouTube(page);
    await openGrid(page, "youtube");
    await page.keyboard.press("i");
    // Peeked, the strip shows the title at a phone's width.
    await expect(stage(page).locator(".video-dock-title")).toBeVisible();
    await expect(player(page)).toHaveAttribute("data-state", "1");
    await page.keyboard.press("Escape");
    const region = page.getByRole("region", {
      name: "Docked video: Image article",
    });
    await expect(region).toBeVisible();
    await expect(region.locator(".video-dock-title")).toBeHidden();
    await expect(
      region.getByRole("button", { name: "Expand the Dock" }),
    ).toBeVisible();
  });
}

for (const width of [phoneViewportMaxWidth, 1280]) {
  test(`a desktop Dock at ${width}px sets its title in the title face, with the full title on hover`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 844 });
    await stubYouTube(page);
    await openGrid(page, "youtube");
    await dockFromPeek(page);
    const title = docked(page).locator(".video-dock-title");
    await expect(title).toBeVisible();
    await expect(title).toHaveCSS("font-family", /^"?Instrument Sans"?,/);
    await expect(title).toHaveAttribute("title", "Image article");
  });
}

for (const touch of [true, false]) {
  test.describe(`a ${touch ? "touch" : "mouse"} Peek on a short screen`, () => {
    test.use({ viewport: landscapePhone, hasTouch: touch });

    test("fits its 16:9 frame and strip in the viewport", async ({ page }) => {
      await stubYouTube(page);
      await openGrid(page, "youtube", false, "M");
      await page.keyboard.press("i");
      await expect(player(page)).toHaveAttribute("data-state", "1");
      await animationsFinished(page.locator("html"), { subtree: true });
      await expect
        .poll(() =>
          stage(page).evaluate((element) => {
            const frame = element.querySelector("iframe");
            const strip = element.querySelector(".video-dock-strip");
            if (!frame || !strip) return "missing";
            const video = frame.getBoundingClientRect();
            const bar = strip.getBoundingClientRect();
            const buttons = [
              ...element.querySelectorAll(".video-dock-action"),
            ].map((button) => button.getBoundingClientRect());
            return {
              ratio: Math.round((video.width / video.height) * 100) / 100,
              stripAbove: bar.bottom <= video.top + 0.5,
              inside:
                bar.top >= -0.5 &&
                video.bottom <= innerHeight + 0.5 &&
                video.left >= -0.5 &&
                video.right <= innerWidth + 0.5,
              fills: Math.round(bar.height + video.height) === innerHeight,
              buttons: buttons.map((box) =>
                Math.round(Math.min(box.width, box.height)),
              ),
            };
          }),
        )
        .toEqual({
          ratio: 1.78,
          stripAbove: true,
          inside: true,
          fills: true,
          buttons: touch ? [44, 44] : [32, 32],
        });
    });
  });
}
