import { shortPeekMaxHeight } from "../src/viewport";
import { animationsFinished } from "./animations";
import { paintedTextContrast } from "./contrast";
import { clickCellTitle, openGrid } from "./grid-fixture";
import { chromeRootTint, peekRootTint } from "./palette";
import { neverIdle, openHeldGrid, watchBodyRead } from "./peek-held-body";
import { openReader } from "./reader";
import {
  activateStandalone,
  rootTint,
  simulateSafeArea,
  simulateStatusBar,
} from "./standalone";
import { expect, type Page, test } from "./test";
import { landscapePhone, landscapeTablet, line, touchGesture } from "./touch";
import { stubYouTube } from "./youtube-stub";

// A phone on its side is past the phone edge, but too short for the desktop
// Peek's bars and filmstrip to leave its image any room: a touch screen at
// most 500px high gets the Peek's phone layout, whatever its width (#223).

/** What the Peek opens on: a 1600×1000 Lead Image over a body whose images
 * bring a filmstrip, or over one with none, already in or still to come. */
const sets = {
  "with a filmstrip": { count: 15, late: false },
  "with one image": { count: 1, late: false },
  "with a filmstrip that arrives later": { count: 15, late: true },
  "with one image whose body arrives later": { count: 1, late: true },
};
type ImageSet = keyof typeof sets;

/** The image's size as drawn, to the pixel. */
const imageSize = (page: Page) =>
  page.locator(".lb-frame").evaluate((frame) => {
    const { width, height } = frame.getBoundingClientRect();
    return `${Math.round(width)}×${Math.round(height)}`;
  });

/** Opens the Peek on `set` from the grid, at the page's own viewport. */
async function openSet(page: Page, set: ImageSet) {
  const { count, late } = sets[set];
  const { width, height } = page.viewportSize() ?? landscapePhone;
  const { cell, release } = await openHeldGrid(page, {
    width,
    height,
    lead: [1600, 1000],
    count,
  });
  const strip = page.locator(".lb-strip");
  const bodyRead = await watchBodyRead(page);
  const overlay = page.locator(".lb-overlay");
  if (!late) {
    // A pointer reaching the Peek pill fetches the body.
    release();
    await cell.locator(".peek-pill").hover();
    await bodyRead();
  }
  await page.keyboard.press("i");
  await expect(overlay).toBeVisible();
  if (late) {
    await expect(strip).toHaveCount(0);
    release();
    await bodyRead();
  }
  if (count > 1) await expect(strip).toBeVisible();
  await animationsFinished(overlay, { subtree: true });
}

// [viewport, touch, the image's size for each set]. The short touch screens
// take the size the phone layout gives at 723×390, the height less 20px either
// side; the rest are the desktop layout's, as they were before #223.
for (const [viewport, touch, sizes] of [
  [landscapePhone, true, ["560×350", "560×350", "560×350", "560×350"]],
  [
    { width: 932, height: 430 },
    true,
    ["624×390", "624×390", "624×390", "624×390"],
  ],
  [landscapePhone, false, ["262×164", "458×286", "262×164", "262×164"]],
  [
    { width: 1180, height: 820 },
    true,
    ["950×594", "1140×713", "950×594", "950×594"],
  ],
  [landscapeTablet, true, ["598×374", "794×496", "598×374", "598×374"]],
] as const)
  test.describe(`${touch ? "under touch" : "with a mouse"} at ${viewport.width}×${viewport.height}`, () => {
    test.use({ viewport, hasTouch: touch });

    for (const [index, set] of (Object.keys(sets) as ImageSet[]).entries())
      test(`a 1600×1000 Lead Image ${set} shows at ${sizes[index]}`, async ({
        page,
      }) => {
        await openSet(page, set);
        await expect.poll(() => imageSize(page)).toBe(sizes[index]);
      });
  });

/** Where the Peek's bars are and which layout's controls it draws: the phone's
 * bars run edge to edge over the image, with dots and a grabber, and the
 * desktop's float clear of the edges, with nav zones. */
const layout = (page: Page) =>
  page.locator(".lb-overlay").evaluate((overlay) => {
    const edges = (selector: string) => {
      const box = overlay.querySelector(selector)?.getBoundingClientRect();
      if (!box) return "none";
      const { left, top, right, bottom } = box;
      const spans = left === 0 && right === innerWidth;
      if (spans && top === 0) return "along the top";
      return spans && bottom === innerHeight ? "along the bottom" : "floating";
    };
    return {
      top: edges(".lb-top"),
      caption: edges(".lb-caption"),
      zones: overlay.querySelectorAll(".lb-zone").length,
      dots: overlay.querySelectorAll(".lb-dots span").length,
      grabbers: overlay.querySelectorAll(".lb-grabber").length,
    };
  });
const phoneLayout = {
  top: "along the top",
  caption: "along the bottom",
  zones: 0,
  dots: 3,
  grabbers: 1,
};
const desktopLayout = {
  top: "floating",
  caption: "floating",
  zones: 2,
  dots: 0,
  grabbers: 0,
};

const caption = "A ridge over the valley at dusk";
/** Three 1600×1000 images, each with a caption. */
const captioned = [1, 2, 3]
  .map(
    (n) =>
      `<figure><img src="/media/e2e/lightbox-images/${n}.svg" width="1600" height="1000" alt=""><figcaption>${caption}</figcaption></figure>`,
  )
  .join("");

/** Opens the Peek on `captioned`, from the grid or from the reader's body. */
async function openCaptioned(
  page: Page,
  from: "grid" | "reader" = "grid",
  { awake = false } = {},
) {
  const { cell } = await openGrid(page, "body", false, "M", {
    body: captioned,
  });
  if (awake) await neverIdle(page);
  if (from === "grid") await page.keyboard.press("i");
  else {
    await clickCellTitle(cell);
    const reader = openReader(page);
    await animationsFinished(reader);
    await reader.locator(".article-body .lb-inline").first().click();
  }
  const overlay = page.locator(".lb-overlay");
  await expect(overlay).toBeVisible();
  await expect(page.locator(".lb-counter")).toHaveText("1 / 3");
  await expect(page.locator("#lb-caption")).toHaveText(caption);
  await animationsFinished(overlay, { subtree: true });
  return overlay;
}

for (const viewport of [landscapePhone, { width: 932, height: 430 }])
  test.describe(`the phone layout under touch at ${viewport.width}×${viewport.height}`, () => {
    test.use({ viewport, hasTouch: true });

    for (const from of ["grid", "reader"] as const)
      test(`opens from the ${from} with the phone's bars, dots and image size`, async ({
        page,
      }) => {
        await openCaptioned(page, from);
        await expect.poll(() => layout(page)).toEqual(phoneLayout);
        const height = viewport.height - 40;
        await expect
          .poll(() => imageSize(page))
          .toBe(`${height * 1.6}×${height}`);
      });

    test("idles as a phone does: the bars go and the dots show", async ({
      page,
    }) => {
      const overlay = await openCaptioned(page);
      await expect(overlay).toHaveAttribute("data-idle", "", { timeout: 6000 });
      await expect(page.locator(".lb-top")).toHaveCSS("opacity", "0");
      await expect(page.locator(".lb-caption")).toHaveCSS("opacity", "0");
      await expect(page.locator(".lb-dots")).toHaveCSS("opacity", "1");
    });

    test("zoomed, the counter gives the scale and no minimap or second ratio shows", async ({
      page,
    }) => {
      const overlay = await openCaptioned(page);
      await overlay.getByRole("button", { name: "Zoom in" }).tap();
      await expect(overlay).toHaveAttribute("data-zoom", "");
      await expect(page.locator(".lb-counter")).toHaveText(
        /^1 \/ 3 · \d\.\d×$/,
      );
      await expect(page.locator(".lb-ratio, .lb-minimap")).toHaveCount(0);
    });
  });

test.describe("a filmstrip in the installed app on its side, at 844×390", () => {
  test.use({ viewport: landscapePhone, hasTouch: true });

  test("lies inside the side safe area", async ({ page }) => {
    const inset = 47;
    await simulateSafeArea(page, { left: inset, right: inset });
    await openSet(page, "with a filmstrip");
    // The strip's own box: it scrolls, so its later tiles lie past it.
    await expect
      .poll(() =>
        page.locator(".lb-strip").evaluate((strip) => {
          const { left, right } = strip.getBoundingClientRect();
          return [left, innerWidth - right];
        }),
      )
      .toEqual([inset + 14, inset + 14]);
  });
});

const upright = { width: landscapePhone.height, height: landscapePhone.width };
for (const [turn, from, to, size] of [
  ["onto its side", upright, landscapePhone, "560×350"],
  ["upright", landscapePhone, upright, "350×219"],
] as const)
  test.describe(`a phone turned ${turn}`, () => {
    test.use({ viewport: from, hasTouch: true });

    test("keeps the Peek open on its image, in the phone layout", async ({
      page,
    }) => {
      await openCaptioned(page);
      const middle = { x: from.width / 2, y: from.height / 2 };
      await touchGesture(page, [
        line(
          { ...middle, x: middle.x + 120 },
          { ...middle, x: middle.x - 120 },
        ),
      ]);
      const counter = page.locator(".lb-counter");
      await expect(counter).toHaveText("2 / 3");
      // The swipe has settled once the frame draws the second image.
      const shown = page.locator(".lb-frame .lb-image");
      await expect(shown).toHaveAttribute("src", /\/2\.svg$/);

      await page.setViewportSize(to);
      await expect.poll(() => imageSize(page)).toBe(size);
      await expect.poll(() => layout(page)).toEqual(phoneLayout);
      await expect(counter).toHaveText("2 / 3");
      await expect(shown).toHaveAttribute("src", /\/2\.svg$/);
    });
  });

test.describe("over a white image under touch at 844×390", () => {
  test.use({ viewport: landscapePhone, hasTouch: true });

  test("the bars' text reaches 4.5:1 at rest and zoomed", async ({ page }) => {
    await page.route("**/media/e2e/lightbox-images/*.svg", (route) =>
      route.fulfill({
        contentType: "image/svg+xml",
        body: '<svg xmlns="http://www.w3.org/2000/svg" width="1600" height="1000"><rect width="1600" height="1000" fill="#ffffff"/></svg>',
      }),
    );
    const overlay = await openCaptioned(page, "grid", { awake: true });
    await expect(page.locator(".lb-image[data-decoded]")).toBeVisible();
    const contrast = async (state: string) => {
      for (const text of [".lb-counter", "#lb-caption"])
        expect(
          await paintedTextContrast(page.locator(text)),
          `${text} ${state}`,
        ).toBeGreaterThanOrEqual(4.5);
    };
    await contrast("at rest");
    // A double-tap zooms it to lie behind the whole of both bars.
    for (let tap = 0; tap < 2; tap++)
      await page.touchscreen.tap(
        landscapePhone.width / 2,
        landscapePhone.height / 2,
      );
    await expect(overlay).toHaveAttribute("data-zoom", "");
    for (const part of [".lb-frame", ".lb-top", ".lb-caption"])
      await animationsFinished(page.locator(part), { subtree: true });
    await expect
      .poll(async () => {
        const box = await page.locator(".lb-frame").boundingBox();
        return box && box.y <= 0 && box.y + box.height >= landscapePhone.height;
      })
      .toBe(true);
    await contrast("zoomed");
  });
});

// iOS tints the status bar and its edge blur from the root background, which
// follows the phone layout of the image Peek on top; the page under it, and
// the video Peek, keep the desktop's chrome at this width.
test.describe("in the installed app under touch at 844×390", () => {
  test.use({ viewport: landscapePhone, hasTouch: true, colorScheme: "light" });
  const chrome = [chromeRootTint.light, chromeRootTint.light];
  const scrim = [peekRootTint, peekRootTint];

  for (const from of ["grid", "reader"] as const)
    test(`the image Peek over the ${from} takes the root tint and clears a top inset`, async ({
      page,
    }) => {
      const overlay = await openCaptioned(page, from);
      await simulateStatusBar(page, 24);
      await activateStandalone(page);
      await expect.poll(() => rootTint(page)).toEqual(scrim);
      // The bar's 44px, below the inset and the 16px its edge blur takes.
      await expect
        .poll(async () => (await page.locator(".lb-top").boundingBox())?.height)
        .toBe(44 + 24 + 16);
      await expect(overlay).toHaveAttribute("data-idle", "", { timeout: 6000 });
      await expect.poll(() => rootTint(page)).toEqual(scrim);
      await page.keyboard.press("Escape");
      await expect(overlay).toHaveCount(0);
      await expect.poll(() => rootTint(page)).toEqual(chrome);
    });

  test("the video Peek leaves the root tint alone", async ({ page }) => {
    await stubYouTube(page);
    await openGrid(page, "youtube");
    await activateStandalone(page);
    await page.keyboard.press("i");
    await expect(page.locator(".video-peek")).toBeVisible();
    await expect.poll(() => rootTint(page)).toEqual(chrome);
  });
});

// Just below the height edge and at it, under touch past the phone's width.
for (const [height, name, expected] of [
  [shortPeekMaxHeight - 1, "phone", phoneLayout],
  [shortPeekMaxHeight, "desktop", desktopLayout],
] as const)
  test.describe(`under touch at ${landscapePhone.width}×${height}`, () => {
    test.use({
      viewport: { width: landscapePhone.width, height },
      hasTouch: true,
    });

    test(`the Peek has its ${name} layout`, async ({ page }) => {
      await openCaptioned(page);
      await expect.poll(() => layout(page)).toEqual(expected);
    });
  });

for (const [viewport, touch] of [
  [landscapePhone, false],
  [{ width: 1180, height: 820 }, true],
  [landscapeTablet, true],
] as const)
  test.describe(`the desktop layout ${touch ? "under touch" : "with a mouse"} at ${viewport.width}×${viewport.height}`, () => {
    test.use({ viewport, hasTouch: touch });

    test("keeps its floating bars and nav zones", async ({ page }) => {
      await openCaptioned(page);
      await expect.poll(() => layout(page)).toEqual(desktopLayout);
    });
  });
