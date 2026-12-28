import { phoneViewportMaxWidth } from "../src/viewport";
import {
  animationsFinished,
  animationTimeline,
  startedAnimations,
} from "./animations";
import { tabTo } from "./focus";
import { clickCellTitle, openGrid } from "./grid-fixture";
import { offOrigin, provideShownFrame, type ShownWindow } from "./peek-frame";
import { openReader } from "./reader";
import {
  activateStandalone,
  rootTint,
  simulateSafeArea,
  simulateStatusBar,
} from "./standalone";
import { expect, type Locator, type Page, test } from "./test";
import { landscapePhone, landscapeTablet, line, touchGesture } from "./touch";
import { stubYouTube } from "./youtube-stub";

// Play sits on the photo above the title (#95): on the photo, centred
// across it and midway between the top band (44px deep) and the title; in
// the band, where the photo above the title is too short, in the Peek's
// place at the top right. A ResizeObserver places it after the cell lays
// out, so wait for it to rest there (#58).
async function expectPlayAboveTitle(
  cell: Locator,
  play: Locator,
  place: "photo" | "band",
) {
  await expect(play).toHaveAttribute("data-place", place);
  await expect
    .poll(() =>
      cell.evaluate((c, place) => {
        const p = c.querySelector(".video-play")?.getBoundingClientRect();
        const t = c.querySelector(".cell-copy h2")?.getBoundingClientRect();
        if (!p || !t) return "missing Play button or title bounds";
        const box = c.getBoundingClientRect();
        if (place === "band")
          return JSON.stringify({
            size: [p.width, p.height],
            // Inset from inside the cell's border, as the Peek's is.
            top: Math.round(p.top - box.top - c.clientTop),
            right: Math.round(box.right - c.clientLeft - p.right),
          });
        return JSON.stringify({
          size: [p.width, p.height],
          x: Math.round((p.left + p.right) / 2 - (box.left + box.right) / 2),
          // Positioned from the cell's padding box, inside its border.
          y: Math.round(
            (p.top + p.bottom) / 2 - (box.top + c.clientTop + 44 + t.top) / 2,
          ),
          clearOfTitle: p.bottom <= t.top,
        });
      }, place),
    )
    .toBe(
      place === "band"
        ? JSON.stringify({ size: [30, 30], top: 7, right: 7 })
        : JSON.stringify({ size: [48, 48], x: 0, y: 0, clearOfTitle: true }),
    );
}

test("grid peek grows, navigates, and restores focus without marking read", async ({
  page,
}) => {
  const { cell, mutations } = await openGrid(page);
  let release = () => {};
  const pending = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route("**/archive/peek.html", async (route) => {
    await pending;
    await route.fallback();
  });
  await page.keyboard.press("i");
  await expect(page.locator(".lb-overlay")).toBeVisible();
  await expect(page.locator(".lb-image").first()).toHaveAttribute(
    "src",
    /1.svg$/,
  );
  await expect(page.locator(".lb-counter")).toHaveCount(0);
  release();
  await expect(page.locator(".lb-counter")).toHaveText("1 / 3");
  await page.keyboard.press("ArrowRight");
  await expect(page.locator(".lb-counter")).toHaveText("2 / 3");
  await expect(page.locator(".lb-image").first()).toHaveAttribute(
    "src",
    /2.svg$/,
  );
  await page.keyboard.press("m");
  await page.keyboard.press("f");
  await page.keyboard.press("Escape");
  await expect(page.locator(".lb-overlay")).toHaveCount(0);
  await expect(cell.locator(".cell-main")).toBeFocused();
  await expect(cell).not.toHaveClass(/is-read/);
  expect(mutations).toEqual([]);
});

test("Enter and Space press the focused Peek control, and v opens the original", async ({
  page,
  context,
}) => {
  await page.setViewportSize({ width: 1280, height: 844 });
  const { cell } = await openGrid(page);
  const opened: string[] = [];
  context.on("page", (popup) => opened.push(popup.url()));
  await page.keyboard.press("i");
  const overlay = page.locator(".lb-overlay");
  await expect(page.locator(".lb-counter")).toHaveText("1 / 3");
  const zoomIn = page.getByRole("button", { name: "Zoom in", exact: true });
  await expect(zoomIn).toBeVisible();
  await tabTo(page, zoomIn);
  await page.keyboard.press("Enter");
  await expect(overlay).toHaveAttribute("data-zoom", "");
  await expect(
    page.getByRole("button", { name: "Zoom out", exact: true }),
  ).toBeFocused();

  // v opens the original, as it does in the grid. Its page arriving also
  // proves Enter opened none: the context reports pages in order.
  const popup = context.waitForEvent("page");
  await page.keyboard.press("v");
  await (await popup).waitForURL(/\/lightbox-images\/1\.svg$/);
  expect(opened).toHaveLength(1);
  await expect(overlay).toBeVisible();

  const close = page.getByRole("button", {
    name: "Close Peek",
    exact: true,
  });
  await tabTo(page, close);
  await page.keyboard.press("Space");
  await expect(overlay).toHaveCount(0);
  await expect(cell.locator(".cell-main")).toBeFocused();
  expect(opened).toHaveLength(1);
});

test("Enter and Space press a clamped caption, which is a control too", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 844 });
  await openGrid(page, "body", false, "M", {
    body: `<figure><img src="/media/e2e/lightbox-images/1.svg" width="1600" height="1000" alt=""><figcaption>${"A long caption that runs past two lines, ".repeat(7)}and ends here.</figcaption></figure>`,
  });
  await page.keyboard.press("i");
  const caption = page.locator("#lb-caption");
  await expect(caption).toHaveAttribute("aria-expanded", "false");
  await tabTo(page, caption);
  await page.keyboard.press("Enter");
  await expect(caption).toHaveAttribute("aria-expanded", "true");
  await page.keyboard.press("Space");
  await expect(caption).toHaveAttribute("aria-expanded", "false");
  await expect(page.locator(".lb-overlay")).toBeVisible();
  await expect(caption).toBeFocused();
});

test("Escape closes the ? card first and leaves the Peek on its image", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 844 });
  await openGrid(page);
  await page.keyboard.press("i");
  const overlay = page.locator(".lb-overlay");
  await expect(page.locator(".lb-counter")).toHaveText("1 / 3");
  await page.keyboard.press("j");
  await expect(page.locator(".lb-counter")).toHaveText("2 / 3");
  const original = page.getByRole("button", {
    name: "Open original",
    exact: true,
  });
  await tabTo(page, original);
  await page.keyboard.press("?");
  const card = page.getByRole("region", { name: "Image keyboard help" });
  await expect(card).toBeVisible();
  await expect(card).not.toContainText("Reader keys");
  await expect(
    card.locator("div", { hasText: "Open original" }).locator("kbd"),
  ).toHaveText("v");
  await expect(
    card.getByRole("button", {
      name: "Close image keyboard help",
      exact: true,
    }),
  ).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(card).toHaveCount(0);
  await expect(page.locator(".lb-counter")).toHaveText("2 / 3");
  await expect(page.getByRole("dialog")).toBeVisible();
  await expect(overlay).not.toHaveAttribute("data-closing", "");
  await expect(original).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(overlay).toHaveCount(0);
});

test("video without a body has no image action", async ({ page }) => {
  await openGrid(page, "video");
  await page.keyboard.press("i");
  await expect(page.locator(".lb-overlay")).toHaveCount(0);
  await page.keyboard.press("Shift+F10");
  await expect(page.locator(".action-sheet-layer")).toBeVisible();
  await expect(
    page.getByRole("button", { name: "View images", exact: true }),
  ).toHaveCount(0);
});

for (const kind of ["image", "body"]) {
  test(`action sheet opens ${kind} images and returns focus`, async ({
    page,
  }) => {
    if (kind === "body")
      await page.setViewportSize({ width: 390, height: 844 });
    const { cell, mutations } = await openGrid(page, kind);
    await page.keyboard.press("Shift+F10");
    await page
      .locator(".action-sheet-layer")
      .getByRole("button", { name: "View images", exact: true })
      .click();
    await expect(page.locator(".lb-overlay")).toBeVisible();
    await expect(page.locator(".lb-counter")).toHaveText(
      kind === "body" ? "1 / 2" : "1 / 3",
    );
    await page.screenshot({
      path: `/tmp/sema-grid-lightbox-${kind}.png`,
      animations: "disabled",
    });
    await page.keyboard.press("Escape");
    await expect(cell.locator(".cell-main")).toBeFocused();
    expect(mutations).toEqual([]);
  });
}

for (const method of ["key", "button"]) {
  test(`flip by ${method} opens reader and Back returns to grid`, async ({
    page,
  }) => {
    const { cell } = await openGrid(page);
    await page.keyboard.press("i");
    await expect(page.locator(".lb-overlay")).toBeVisible();
    if (method === "key") await page.keyboard.press("o");
    else
      await page
        .getByRole("button", { name: "Flip to reader", exact: true })
        .click();
    await expect(page.locator(".lb-overlay")).toHaveCount(0);
    await expect(openReader(page)).toBeVisible();
    await page.goBack();
    await expect(page.locator(".reader")).toHaveCount(0);
    await expect(page.locator(".lb-overlay")).toHaveCount(0);
    await expect(cell).toBeVisible();
    await expect(cell).toHaveClass(/is-read/);
  });
}

// A pointer grows the image Peek from its cell and shrinks it back; a key
// opens and closes it in place, scrim included (input-modality.ts), as the
// video Peek does. Each step holds the animation timeline, so its polls read
// the first frame of whatever it started, and a move or fade that ran would
// hold there. A close's last frame is the Peek gone, so a close is read where
// it starts: in the microtask after the task that closed it, a Peek leaving in
// place has already unmounted, while one that animates waits out its motion.
test("the image Peek moves for a pointer, not a key", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 844 });
  const { cell } = await openGrid(page);
  const hold = await animationTimeline(page);
  const overlay = page.locator(".lb-overlay");
  const frame = page.locator(".lb-frame");
  const opacity = () =>
    page
      .locator(".lb-scrim")
      .evaluate((element) => getComputedStyle(element).opacity);
  // The top bar, whose entrance waits for a grow to land.
  const chromeOpacity = () =>
    page
      .locator(".lb-top")
      .evaluate((element) => getComputedStyle(element).opacity);
  // How far the frame's painted box sits from its laid-out one: zero once
  // nothing transforms it.
  const offFinal = () =>
    frame.evaluate((element) => {
      const box = element.getBoundingClientRect();
      const laidOut = element as HTMLElement;
      return [
        box.left - laidOut.offsetLeft,
        box.top - laidOut.offsetTop,
        box.width - laidOut.offsetWidth,
        box.height - laidOut.offsetHeight,
      ].map((value) => Math.round(value) || 0);
    });
  const watchClose = () =>
    page.evaluate(() => {
      const record = window as Window & { peekLingered?: boolean };
      record.peekLingered = undefined;
      const observer = new MutationObserver((records) => {
        observer.disconnect();
        record.peekLingered = records[0].target.isConnected;
      });
      observer.observe(document.body, {
        subtree: true,
        attributeFilter: ["data-closing"],
      });
    });
  const lingered = () =>
    page.evaluate(
      () => (window as Window & { peekLingered?: boolean }).peekLingered,
    );

  await hold(true);
  await page.keyboard.press("i");
  await expect(overlay).toBeVisible();
  await expect.poll(offFinal).toEqual([0, 0, 0, 0]);
  await expect.poll(opacity).toBe("1");
  // Only the sharp image's fade as it loads, which is no motion of the Peek's.
  await expect
    .poll(() => startedAnimations(overlay, { except: [".lb-sharp"] }))
    .toEqual([]);
  await watchClose();
  await page.keyboard.press("Escape");
  await expect.poll(lingered).toBe(false);
  await expect(overlay).toHaveCount(0);
  await expect(cell.locator(".cell-main")).toBeFocused();

  await cell.hover();
  await cell.locator(".peek-pill").click();
  await expect(overlay).toBeVisible();
  await expect
    .poll(() => offOrigin(page, '[data-item-id="peek"] img'))
    .toEqual([0, 0, 0, 0]);
  await expect.poll(opacity).toBe("0");
  await expect.poll(chromeOpacity).toBe("0");
  await hold(false);
  await animationsFinished(overlay, { subtree: true });
  await expect.poll(offFinal).toEqual([0, 0, 0, 0]);
  await expect.poll(opacity).toBe("1");

  await hold(true);
  await watchClose();
  await page.getByRole("button", { name: "Close Peek", exact: true }).click();
  await expect.poll(lingered).toBe(true);
  await hold(false);
  await expect(overlay).toHaveCount(0);
});

// A pointer's close ends when its fly-back does, not on a timer: at a tenth
// of the speed, as under SEMA_E2E_STRESS=animation, a 140ms timer once took
// the Peek away 14% of the way back, and a busy main thread does the same
// (#220). Each frame records where the Peek paints, so the last one before it
// unmounts shows how far back it got.
test("the image Peek's pointer close lasts until it reaches its cell", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 844 });
  await openGrid(page);
  const overlay = page.locator(".lb-overlay");
  const timeline = await animationTimeline(page);
  await page.keyboard.press("i");
  await expect(overlay).toBeVisible();
  await animationsFinished(page.locator(".lb-frame"));
  await provideShownFrame(page);
  await page.evaluate(() => {
    const record = window as ShownWindow & { lastPeekBox?: number[] };
    record.lastPeekBox = undefined;
    const frame = () => {
      const box = record.shownPeekFrame?.();
      if (!box) return;
      record.lastPeekBox = box;
      requestAnimationFrame(frame);
    };
    requestAnimationFrame(frame);
  });
  await timeline(false, { rate: 0.1 });
  await page.getByRole("button", { name: "Close Peek", exact: true }).click();
  await expect(overlay).toHaveCount(0);
  await expect
    .poll(() =>
      page.evaluate(() => {
        const last = (window as Window & { lastPeekBox?: number[] })
          .lastPeekBox;
        const cell = document
          .querySelector('[data-item-id="peek"] img')
          ?.getBoundingClientRect();
        if (!last || !cell) return "missing the Peek's last box or the cell";
        return [cell.left, cell.top, cell.width, cell.height].map(
          (value, index) => Math.abs(Math.round(last[index] - value)) <= 2,
        );
      }),
    )
    .toEqual([true, true, true, true]);
});

// Whether the reader's Peek moves depends on the input App reads: App hands
// Reader `lightboxMayAnimate`, and the fixture spec in lightbox.e2e.ts builds
// its own input modality, so this step reaches the reader's Peek through the
// App (#92). A key opens it in place; the fixture spec covers the pointer
// paths and the closes. The timeline is held, so a grow or fade the key
// started would stay listed for as long as the poll runs.
test("a key opens the reader's Peek in place", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 844 });
  await openGrid(page);
  await page.keyboard.press("Enter");
  const origin = openReader(page)
    .locator(".article-body img.lb-openable")
    .first();
  await expect(origin).toBeVisible();
  const hold = await animationTimeline(page);
  const overlay = page.locator(".lb-overlay");

  await hold(true);
  await origin.focus();
  await origin.press("Enter");
  await expect(overlay).toBeVisible();
  // The set holds the lead and both body images, so the list covers the
  // counter, caption and navigation too.
  await expect(page.locator(".lb-counter")).toHaveText("2 / 3");
  // Only the sharp image's fade as it loads, which is no motion of the Peek's.
  await expect
    .poll(() => startedAnimations(overlay, { except: [".lb-sharp"] }))
    .toEqual([]);
  await hold(false);
});

// A closing Peek hands the page back whole: as it goes live, the Peek stops
// holding focus, so a Tab during the fly-back stays where it lands and is
// never pulled back to Close (#212).
test("a Tab out of the image Peek during its fly-back stays out, and the close returns focus to the cell", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 844 });
  const { cell } = await openGrid(page);
  await cell.getByRole("button", { name: "View images", exact: true }).click();
  const overlay = page.locator(".lb-overlay");
  await animationsFinished(page.locator(".lb-frame"));
  const hold = await animationTimeline(page);
  await hold(true);
  await page.getByRole("button", { name: "Close Peek", exact: true }).click();
  await expect(overlay).toBeVisible();
  // Shift+Tab from the Peek's first control leaves it for the page.
  await page
    .getByRole("button", { name: "Previous image", exact: true })
    .focus();
  await page.keyboard.press("Shift+Tab");
  const focusInPeek = () =>
    page.evaluate(() => !!document.activeElement?.closest(".lb-overlay"));
  await expect.poll(focusInPeek).toBe(false);
  await expect(overlay).toBeVisible();
  await hold(false);
  await expect(overlay).toHaveCount(0);
  await expect(cell.locator(".cell-main")).toBeFocused();
});

// `z` zooms in place for a key, and a pointer's zoom keeps its transition
// (#135). The timeline is held, so a transition a key started would hold the
// frame at its fitted size, and stay listed, for as long as the polls run.
test("a key zooms the Peek in place, and a pointer's zoom moves", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 844 });
  await openGrid(page);
  const hold = await animationTimeline(page);
  const overlay = page.locator(".lb-overlay");
  const zoomIn = page.getByRole("button", { name: "Zoom in", exact: true });
  const zoomOut = page.getByRole("button", { name: "Zoom out", exact: true });
  // The frame's painted width: the lead's natural 1600px once zoomed to 1:1.
  const paintedWidth = () =>
    page
      .locator(".lb-frame")
      .evaluate((element) => Math.round(element.getBoundingClientRect().width));
  // Only the sharp image's fade as it loads, which is no motion of the Peek's.
  const started = () => startedAnimations(overlay, { except: [".lb-sharp"] });

  await page.keyboard.press("i");
  await expect(zoomIn).toBeVisible();
  await hold(true);
  await page.keyboard.press("z");
  await expect(zoomOut).toBeVisible();
  await expect(page.locator(".lb-ratio")).toHaveText("1:1");
  await expect.poll(paintedWidth).toBe(1600);
  await expect.poll(started).toEqual([]);
  await page.keyboard.press("z");
  await expect(zoomIn).toBeVisible();
  await expect.poll(paintedWidth).toBeLessThan(1280);
  await expect.poll(started).toEqual([]);

  await zoomIn.click();
  await expect(zoomOut).toBeVisible();
  await expect.poll(started).toContain("transition:transform on .lb-frame");
  await expect.poll(paintedWidth).toBeLessThan(1280);
  await hold(false);
  await expect.poll(paintedWidth).toBe(1600);
});

// A Flip's reader takes the Peek's place: it doesn't slide in from the side,
// even for the touch that would slide any other open in (input-modality.ts).
// A reader that slides carries `reader-in` for its whole visit, so its
// computed animation can't read `none` on any run that slid.
test.describe("on a touch screen", () => {
  test.use({ hasTouch: true });

  test("a Flip opens the reader in place", async ({ page }) => {
    await openGrid(page);
    await page.keyboard.press("i");
    await expect(page.locator(".lb-overlay")).toBeVisible();
    await page
      .getByRole("button", { name: "Flip to reader", exact: true })
      .tap();
    await expect(openReader(page)).toBeVisible();
    await expect(openReader(page)).toHaveCSS("animation-name", "none");
  });
});

// The grid Peek names itself by its Item and image, names the Lead Image by
// the Item's title, and says Peek and Flip, never lightbox (#132).
test("the grid Peek's accessible names", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 844 });
  await openGrid(page);
  await page.keyboard.press("i");
  const dialog = page.getByRole("dialog");
  await expect(page.locator(".lb-counter")).toHaveText("1 / 3");
  await expect(dialog).toMatchAriaSnapshot(`
    - dialog "Image article, image 1 of 3":
      - img "Image article"
      - button "Previous image" [disabled]
      - button "Next image"
      - banner:
        - text: 1 / 3
        - button "Open original"
        - button "Flip to reader"
        - button "Close Peek"
  `);
  await expect(dialog.getByRole("button", { name: /zone/ })).toHaveCount(0);
  await page.keyboard.press("j");
  await expect(dialog).toMatchAriaSnapshot(`
    - dialog "Image article, image 2 of 3":
      - img "Second"
  `);
  await expect(dialog).toHaveAccessibleDescription("Second");
  await page.keyboard.press("?");
  await expect(
    page.getByRole("region", { name: "Image keyboard help" }),
  ).toMatchAriaSnapshot(`
    - region "Image keyboard help":
      - text: IMAGE · 2 OF 3
      - button "Close image keyboard help"
      - term: ← / k · → / j
      - definition: Previous / next image
      - term: Escape / i
      - definition: Close Peek
      - term: z
      - definition: Toggle fit / 1:1
      - term: Home / End
      - definition: First / last image
      - term: v
      - definition: Open original
      - term: Tab / Shift+Tab
      - definition: Cycle Peek controls
      - term: "?"
      - definition: Show / hide this card
      - term: o
      - definition: Flip to reader
  `);
});

test("reader lightbox does not offer or respond to the reader flip", async ({
  page,
}) => {
  await page.goto("/e2e/header-fixture.html?view=reader&lightbox=1");
  await page.locator(".lb-openable").first().click();
  await expect(
    page.getByRole("button", { name: "Flip to reader", exact: true }),
  ).toHaveCount(0);
  await page.keyboard.press("o");
  await expect(page.locator(".lb-overlay")).toBeVisible();
  await page.keyboard.press("?");
  await expect(page.locator(".lb-help")).not.toContainText("Flip to reader");
});

test("closing a peek aborts its pending body and a late response cannot reopen it", async ({
  page,
}) => {
  const { cell, mutations } = await openGrid(page);
  let release = () => {};
  const pending = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route("**/archive/peek.html", async (route) => {
    await pending;
    await route.fallback();
  });
  const requested = page.waitForRequest("**/archive/peek.html");
  await page.keyboard.press("i");
  await requested;
  const aborted = page.waitForEvent("requestfailed", {
    predicate: (request) => request.url().endsWith("/archive/peek.html"),
  });
  await page.keyboard.press("Escape");
  await aborted;
  release();
  await expect(page.locator(".lb-overlay")).toHaveCount(0);
  await expect(cell.locator(".cell-main")).toBeFocused();
  expect(mutations).toEqual([]);
});

// An Item without stored variants has no sharper copy to fetch, so its lead
// opens as it is (#131): `media_variants: []` once opened every grid lead
// blurred under a progress bar. Both mark the frame in the render that opens
// it, so a record of every node the Peek adds sees them even if they leave.
test("a lead without variants opens with no progress and no soft copy", async ({
  page,
}) => {
  await openGrid(page, "image", false, "M", {
    lead: { media_url: "/media/e2e/lightbox-images/1.svg", media_variants: [] },
  });
  // A lead still loading in its cell does open under a progress bar (#216).
  await expect
    .poll(() =>
      page
        .locator('[data-item-id="peek"] img')
        .evaluate((element) => (element as HTMLImageElement).naturalWidth),
    )
    .toBeGreaterThan(0);
  await page.evaluate(() => {
    const seen: string[] = [];
    (window as unknown as { seen: string[] }).seen = seen;
    new MutationObserver((records) => {
      for (const record of records)
        for (const node of record.addedNodes)
          if (node instanceof Element)
            for (const element of [node, ...node.querySelectorAll("*")])
              for (const name of ["lb-progress", "lb-soft", "lb-sharp"])
                if (element.classList.contains(name)) seen.push(name);
    }).observe(document.body, { childList: true, subtree: true });
  });
  await page.keyboard.press("i");
  const image = page.locator(".lb-image").first();
  await expect(image).toHaveAttribute("src", /1.svg$/);
  await expect
    .poll(() =>
      image.evaluate((element) => (element as HTMLImageElement).naturalWidth),
    )
    .toBeGreaterThan(0);
  // The body's set lands after the lead's own load would have settled.
  await expect(page.locator(".lb-counter")).toHaveText("1 / 3");
  await expect
    .poll(() =>
      page.evaluate(() => (window as unknown as { seen: string[] }).seen),
    )
    .toEqual([]);
  await expect(image).not.toHaveClass(/lb-soft/);
});

// A grid lead that failed to load opens as the failure state, with or without
// variants to try, at a phone and a desktop width (#131). A failure in the
// middle of a set is the reader's, covered in lightbox.e2e.ts.
for (const variants of [false, true])
  for (const width of [390, 1280])
    test(`a lead that fails to load opens as the failure state: variants ${variants}, ${width}px`, async ({
      page,
    }) => {
      await page.setViewportSize({ width, height: 844 });
      await page.route("**/media/e2e/missing/**", (route) =>
        route.fulfill({ status: 404, body: "" }),
      );
      const { cell } = await openGrid(page, "image", false, "M", {
        lead: {
          media_url: "/media/e2e/missing/lead.jpg",
          media_variants: variants
            ? [
                {
                  url: "/media/e2e/missing/lead-640.jpg",
                  width: 640,
                  height: 400,
                },
                {
                  url: "/media/e2e/missing/lead-1600.jpg",
                  width: 1600,
                  height: 1000,
                },
              ]
            : [],
        },
      });
      await expect(cell).toHaveClass(/media-failed/);
      await page.keyboard.press("i");
      const failure = page.locator(".lb-failure");
      await expect(failure).toContainText("Image could not be loaded.");
      await expect(
        failure.getByRole("button", { name: "Open original" }),
      ).toBeVisible();
      await expect(page.locator(".lb-image, .lb-progress")).toHaveCount(0);
    });

// `i` on an Item with only a body opens the Peek at once, loading on an empty
// frame, rather than waiting for the body (#131).
test("an Item with only a body shows the Peek before its body arrives", async ({
  page,
}) => {
  await openGrid(page, "body");
  let release = () => {};
  const pending = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route("**/archive/peek.html", async (route) => {
    await pending;
    await route.fallback();
  });
  const requested = page.waitForRequest("**/archive/peek.html");
  await page.keyboard.press("i");
  await requested;
  await expect(page.locator(".lb-overlay")).toBeVisible();
  await expect(page.locator(".lb-frame .lb-progress")).toHaveCount(1);
  await expect(page.locator(".lb-image")).toHaveCount(0);
  await expect(page.locator(".lb-close")).toBeFocused();
  // The ? card counts no images until the set arrives.
  await page.keyboard.press("?");
  const card = page.getByRole("region", { name: "Image keyboard help" });
  await expect(card.locator("header > span")).toHaveText("IMAGE · LOADING");
  release();
  await expect(card.locator("header > span")).toHaveText("IMAGE · 1 OF 2");
  await page.keyboard.press("Escape");
  await expect(card).toHaveCount(0);
  await expect(page.locator(".lb-counter")).toHaveText("1 / 2");
  await expect(page.locator(".lb-image").first()).toHaveAttribute(
    "src",
    /2.svg$/,
  );
  await expect(page.locator(".lb-progress")).toHaveCount(0);
});

// A body with no image to show closes the Peek it opened and says so (#131).
test("an Item with only a body and no images shows the toast and no Peek", async ({
  page,
}) => {
  const { cell, mutations } = await openGrid(page, "body", false, "M", {
    body: "<p>Only words</p>",
  });
  await page.keyboard.press("i");
  await expect(page.locator(".link-toast")).toHaveText(
    "No images in this Item",
  );
  await expect(page.locator(".lb-overlay")).toHaveCount(0);
  await expect(cell.locator(".cell-main")).toBeFocused();
  expect(mutations).toEqual([]);
});

// A body that fails to load says so, rather than that it has no images.
test("an Item with only a body that fails to load says its images could not be loaded", async ({
  page,
}) => {
  const { cell, mutations } = await openGrid(page, "body");
  await page.route("**/archive/peek.html", (route) =>
    route.fulfill({ status: 500, body: "" }),
  );
  await page.keyboard.press("i");
  await expect(page.locator(".link-toast")).toHaveText(
    "Images could not be loaded.",
  );
  await expect(page.locator(".lb-overlay")).toHaveCount(0);
  await expect(cell.locator(".cell-main")).toBeFocused();
  expect(mutations).toEqual([]);
});

for (const declared of [true, false]) {
  test(`lazy detached body image supports zoom with declared dimensions ${declared}`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    await openGrid(page, "body");
    await page.route("**/archive/peek.html", (route) =>
      route.fulfill({
        contentType: "text/html",
        body: `<img loading="lazy" src="/media/portrait.svg" ${declared ? 'width="1600" height="2400"' : ""}>`,
      }),
    );
    let release = () => {};
    const pending = new Promise<void>((resolve) => {
      release = resolve;
    });
    await page.route("**/media/portrait.svg", async (route) => {
      await pending;
      await route.fulfill({
        contentType: "image/svg+xml",
        body: '<svg xmlns="http://www.w3.org/2000/svg" width="1600" height="2400"><path fill="#52697c" d="M0 0h1600v2400H0z"/></svg>',
      });
    });
    await page.keyboard.press("i");
    await expect(page.locator(".lb-overlay")).toBeVisible();
    await expect(
      page.getByRole("button", { name: "Zoom in", exact: true }),
    ).toHaveCount(0);
    release();
    await expect(
      page.getByRole("button", { name: "Zoom in", exact: true }),
    ).toBeVisible();
    await expect
      .poll(async () => {
        const box = await page.locator(".lb-frame").boundingBox();
        return box ? Math.round((box.width / box.height) * 100) : 0;
      })
      .toBe(67);
    await page.keyboard.press("z");
    await expect(
      page.getByRole("button", { name: "Zoom out", exact: true }),
    ).toBeVisible();
    await expect(page.locator(".lb-failure")).toHaveCount(0);
  });
}

for (const method of ["Escape", "i", "button", "Back"]) {
  test(`closing grid lightbox with ${method} preserves the tag filter`, async ({
    page,
  }) => {
    const { cell, mutations } = await openGrid(page, "image", true);
    await expect(page.locator(".scope-cell__title")).toHaveText("#design");
    await page.keyboard.press("i");
    await expect(page.locator(".lb-overlay")).toBeVisible();
    if (method !== "Escape") {
      await page.keyboard.press("#");
      await expect(page.locator(".grid-tag-filter")).not.toHaveClass(/is-open/);
    }
    if (method === "Escape" || method === "i")
      await page.keyboard.press(method);
    else if (method === "Back") await page.goBack();
    else
      await page
        .getByRole("button", { name: "Close Peek", exact: true })
        .click();
    await expect(page.locator(".lb-overlay")).toHaveCount(0);
    await expect(page.locator(".scope-cell__title")).toHaveText("#design");
    await expect(cell.locator(".cell-main")).toBeFocused();
    expect(mutations).toEqual([]);
    if (method === "i") {
      await page.keyboard.press("i");
      await expect(page.locator(".lb-overlay")).toBeVisible();
      await page.keyboard.press("i");
      await expect(page.locator(".lb-overlay")).toHaveCount(0);
      await expect(cell.locator(".cell-main")).toBeFocused();
    }
    // After dismissal, Escape should still clear the filter normally.
    await page.keyboard.press("Escape");
    await expect(page.locator(".scope-cell__title")).not.toHaveText("#design");
  });
}

for (const width of [390, 1280]) {
  for (const size of ["S", "M", "L"]) {
    for (const kind of ["image", "video", "body"]) {
      test(`Peek pill eligibility: ${kind}, ${size}, ${width}px`, async ({
        page,
      }) => {
        await page.setViewportSize({ width, height: 900 });
        const { cell } = await openGrid(page, kind, false, size);
        await expect(
          cell.getByRole("button", { name: "View images", exact: true }),
        ).toHaveCount(kind === "image" && size !== "S" ? 1 : 0);
      });
    }
  }
}

for (const size of ["M", "L"]) {
  test(`Story Peek pill opens only the Lead: ${size}`, async ({ page }) => {
    const { cell, mutations } = await openGrid(page, "image", false, size, {
      story: true,
    });
    const pill = cell.getByRole("button", { name: "View images", exact: true });
    await expect(pill).toHaveCount(1);
    if (size === "L")
      await expect(cell.locator(".story-headline")).toHaveCount(1);
    await expect(cell.locator(".story-headline .peek-pill")).toHaveCount(0);
    await cell.hover();
    await pill.click();
    await expect(page.locator(".lb-overlay")).toBeVisible();
    await expect(page.locator(".lb-image").first()).toHaveAttribute(
      "src",
      /1.svg$/,
    );
    await page.keyboard.press("Escape");
    await expect(cell.locator(".cell-main, .story-lead").first()).toBeFocused();
    expect(mutations).toEqual([]);
  });
}

test("desktop Peek pill reveals on hover and keyboard focus", async ({
  page,
}) => {
  const { cell, mutations } = await openGrid(page);
  const pill = cell.getByRole("button", { name: "View images", exact: true });
  await page.mouse.move(0, 0);
  // At rest: openGrid focuses the cell, and the Cursor's focus shows the
  // Peek, as hover does (#183).
  await cell.locator(".cell-main").blur();
  await expect(pill).toHaveCSS("opacity", "0");
  await cell.hover();
  await expect(pill).toHaveCSS("opacity", "1");
  await page.screenshot({
    path: "/tmp/sema-peek-pill-desktop.png",
    animations: "disabled",
  });
  await page.mouse.move(0, 0);
  await cell.locator(".cell-main").focus();
  await expect(pill).toHaveCSS("opacity", "1");
  // The Feed shortcut in the cell copy precedes the per-cell actions.
  await tabTo(page, pill, 6);
  await expect(pill).toHaveCSS("opacity", "1");
  await page.keyboard.press("Enter");
  await expect(page.locator(".lb-overlay")).toBeVisible();
  await page.keyboard.press("Escape");
  expect(mutations).toEqual([]);
});

test.describe("touch Peek pill", () => {
  test.use({
    viewport: { width: 390, height: 844 },
    hasTouch: true,
    isMobile: true,
  });

  test("tap moves a stale Cursor and opens that Item without Read or Behaviour", async ({
    page,
  }) => {
    const { cell, mutations } = await openGrid(page, "image", false, "M", {
      second: true,
    });
    const other = page.locator('[data-item-id="other"]');
    await expect(cell).toHaveClass(/focused/);
    const pill = other.getByRole("button", {
      name: "View images",
      exact: true,
    });
    await expect(pill).toHaveCSS("opacity", "1");
    await expect
      .poll(async () => {
        const box = await pill.boundingBox();
        return box ? Math.min(box.width, box.height) : 0;
      })
      .toBeGreaterThanOrEqual(44);
    await page.screenshot({
      path: "/tmp/sema-peek-pill-phone.png",
      animations: "disabled",
    });
    // Hold beyond both the pressed-state delay and the long-press threshold.
    const session = await page.context().newCDPSession(page);
    const at = await pill.boundingBox();
    if (!at) throw new Error("Missing Peek pill bounds");
    await session.send("Input.dispatchTouchEvent", {
      type: "touchStart",
      touchPoints: [{ x: at.x + 2, y: at.y + 2 }],
    });
    // biome-ignore lint/plugin: the hold length is the input, past the long-press threshold.
    await page.waitForTimeout(650);
    await expect(other).not.toHaveClass(/pressed/);
    await expect(page.locator(".action-sheet-layer")).toHaveCount(0);
    await session.send("Input.dispatchTouchEvent", {
      type: "touchEnd",
      touchPoints: [],
    });
    await expect(page.locator(".lb-overlay")).toBeVisible();
    await expect(page.locator(".lb-image").first()).toHaveAttribute(
      "src",
      /2.svg$/,
    );
    await expect(page.locator(".reader")).toHaveCount(0);
    await page.keyboard.press("Escape");
    await expect(other).toHaveClass(/focused/);
    await expect(other.locator(".cell-main")).toBeFocused();
    await expect(other).not.toHaveClass(/is-read/);
    expect(mutations).toEqual([]);
  });

  test("Peek pill does not follow an external primary route", async ({
    page,
  }) => {
    const { cell, mutations } = await openGrid(page, "image", false, "M", {
      external: true,
    });
    await expect(cell.locator("a.cell-main")).toHaveAttribute(
      "target",
      "_blank",
    );
    await cell.getByRole("button", { name: "View images", exact: true }).tap();
    await expect(page.locator(".lb-overlay")).toBeVisible();
    expect(page.context().pages()).toHaveLength(1);
    await expect(page.locator(".reader")).toHaveCount(0);
    expect(mutations).toEqual([]);
  });
});

for (const view of ["Front Page", "chrono", "tag", "Archive"]) {
  test(`Read cells retain their Peek pill in ${view}`, async ({ page }) => {
    const { cell, mutations } = await openGrid(
      page,
      "image",
      view === "tag",
      "M",
      {
        read: true,
        order: view === "chrono" ? "chrono" : "interest",
      },
    );
    if (view === "Archive") {
      await page.keyboard.press("Shift+A");
      await expect(cell).toHaveClass(/archive-cell/);
    }
    await cell.hover();
    const before = mutations.length;
    await cell
      .getByRole("button", { name: "View images", exact: true })
      .click();
    await expect(page.locator(".lb-overlay")).toBeVisible();
    await expect(page.locator(".reader")).toHaveCount(0);
    await page.keyboard.press("Escape");
    expect(mutations.slice(before)).toEqual([]);
  });
}

for (const entry of ["glyph", "key", "sheet", "story"]) {
  test(`Video Item Peek from ${entry} records Play without Read, then Flips with position`, async ({
    page,
  }) => {
    await stubYouTube(page);
    const events: string[] = [];
    page.on("request", (request) => {
      if (request.method() === "POST" && request.url().includes("/api/"))
        events.push(request.postData() || "");
    });
    const { cell } = await openGrid(page, "youtube", false, "M", {
      story: entry === "story",
    });
    if (entry === "glyph")
      await cell.getByRole("button", { name: /^Play / }).click();
    else if (entry === "story") {
      await cell.hover();
      await cell.locator(".peek-pill").click();
    } else if (entry === "sheet") {
      await page.keyboard.press("Shift+F10");
      await page
        .locator(".action-sheet-layer")
        .getByRole("button", { name: "Play", exact: true })
        .click();
    } else await page.keyboard.press("i");
    await expect(page.locator(".video-stage iframe")).toBeVisible();
    await expect(cell).not.toHaveClass(/is-read/);
    await expect(page.locator(".reader")).toHaveCount(0);
    await expect
      .poll(() => events.join(" "), { timeout: 10_000 })
      .toContain('"clicked_through":true');
    expect(events.join(" ")).not.toContain('"opened":true');
    await page.keyboard.press("o");
    await expect(page.locator(".video-peek")).toHaveCount(0);
    await expect(page.locator(".reader iframe")).toHaveAttribute(
      "data-seconds",
      "87",
    );
    await expect(page.locator(".video-media-band")).toHaveCount(0);
    await page.screenshot({ path: `/tmp/sema-video-flip-${entry}.png` });
  });
}

test("Video Item main button opens the Poster; Play failure stays in the frame", async ({
  page,
}) => {
  await stubYouTube(page, { failure: "refused" });
  const { cell } = await openGrid(page, "youtube");
  await clickCellTitle(cell);
  await expect(page.locator(".video-media-card")).toBeVisible();
  await expect(page.locator(".article-body")).toContainText("Article body");
  await page.keyboard.press("i");
  await expect(page.locator(".video-failure")).toContainText(
    "Plays on YouTube only",
  );
  await expect(
    page
      .locator(".video-failure")
      .getByRole("link", { name: "Open on YouTube", exact: true }),
  ).toHaveAttribute("href", "https://www.youtube.com/watch?v=dQw4w9WgXcQ");
  await expect(page.locator(".video-media-band")).toHaveCount(0);
  expect(page.context().pages()).toHaveLength(1);
});

for (const key of ["Escape", "i"]) {
  test(`a playing Video Peek closes into the Dock with ${key}`, async ({
    page,
  }) => {
    await stubYouTube(page);
    const { cell } = await openGrid(page, "youtube");
    await page.keyboard.press("i");
    const player = page.locator(".video-stage iframe");
    // Settled playback hands the keyboard back to the Peek, so wait for it.
    await expect(player).toHaveAttribute("data-state", "1");
    const original = await player.elementHandle();
    await player.focus();
    // Shift+Tab out of the player stays in the Peek, on its strip (#133).
    await page.keyboard.press("Shift+Tab");
    await expect(
      page.getByRole("button", { name: "Close Peek" }),
    ).toBeFocused();
    await page.keyboard.press(key);
    await expect(page.locator(".video-peek")).toHaveCount(0);
    await expect(page.locator('.video-stage[data-mode="dock"]')).toBeVisible();
    await expect
      .poll(() =>
        player.evaluate((element, previous) => element === previous, original),
      )
      .toBe(true);
    await expect(cell.locator(".cell-main")).toBeFocused();
    await expect(cell).not.toHaveClass(/is-read/);
  });
}

for (const control of ["Seek", "Pause"]) {
  for (const key of ["Escape", "i", "o"]) {
    test(`${key} works in Video Peek after seeking or pausing with ${control}`, async ({
      page,
    }) => {
      await stubYouTube(page, { controls: true });
      const { cell } = await openGrid(page, "youtube");
      await page.keyboard.press("i");
      await page
        .frameLocator(".video-stage iframe")
        .getByRole("button", { name: control })
        .click();
      await expect(page.locator(".video-stage iframe")).toHaveAttribute(
        "data-state",
        control === "Seek" ? "1" : "2",
      );
      await expect(page.locator(".video-peek")).toBeFocused();
      await page.keyboard.press(key);
      await expect(page.locator(".video-peek")).toHaveCount(0);
      if (key === "o")
        await expect(page.locator(".reader iframe")).toHaveAttribute(
          "data-seconds",
          "87",
        );
      else {
        await expect(cell.locator(".cell-main")).toBeFocused();
        await expect(cell).not.toHaveClass(/is-read/);
      }
    });
  }
}

test("Escape closes Video Peek after leaving other YouTube controls", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await stubYouTube(page, { controls: true });
  await openGrid(page, "youtube");
  await page.keyboard.press("i");
  await page
    .frameLocator(".video-stage iframe")
    .getByRole("button", { name: "Mute" })
    .click();
  await page.mouse.move(1, 1);
  await page.keyboard.press("Escape");
  await expect(page.locator(".video-peek")).toHaveCount(0);
});

for (const gesture of ["click", "double-click"]) {
  test(`Video Item main ${gesture} opens the Poster without Play`, async ({
    page,
  }) => {
    await stubYouTube(page);
    const events: string[] = [];
    page.on("request", (request) => {
      if (request.method() === "POST" && request.url().includes("/api/"))
        events.push(request.postData() || "");
    });
    const { cell } = await openGrid(page, "youtube");
    const main = cell.locator(".cell-main");
    if (gesture === "click") await main.click({ position: { x: 50, y: 50 } });
    else await main.dblclick({ position: { x: 50, y: 50 } });
    await expect(page.locator(".video-media-card")).toBeVisible();
    await expect(page.locator(".video-peek")).toHaveCount(0);
    await expect(page.locator(".reader iframe")).toHaveCount(0);
    await expect
      .poll(() => events.join(" "), { timeout: 10_000 })
      .toContain('"opened":true');
    expect(events.join(" ")).not.toContain('"clicked_through"');
  });
}

for (const width of [1280, 390]) {
  // On a phone an S cell's title starts under the band, so its Play sits
  // in the band, an S action's size, with a 44px target as the Peek's (#95).
  test(`Video Item Play button keeps its target on small cells at ${width}`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 900 });
    await stubYouTube(page);
    const { cell } = await openGrid(page, "youtube", false, "S");
    const play = cell.getByRole("button", {
      name: "Play Image article",
      exact: true,
    });
    const inBand = width < phoneViewportMaxWidth;
    await expect(play).toHaveAttribute("data-place", inBand ? "band" : "photo");
    const glyph = inBand ? 24 : 40;
    await expect
      .poll(async () => {
        const box = await play.boundingBox();
        return box && [box.width, box.height];
      })
      .toEqual([glyph, glyph]);
    if (inBand)
      // The target's edge, 10px out from the glyph's box, is still the Play.
      await expect
        .poll(() =>
          play.evaluate((button) => {
            const box = button.getBoundingClientRect();
            return button.contains(
              document.elementFromPoint(box.left - 9, box.bottom + 9),
            );
          }),
        )
        .toBe(true);
    await expect(cell.locator(".cell-main")).toHaveAccessibleName(
      /^Open Image article/,
    );
    await play.click();
    await expect(page.locator(".video-stage iframe")).toBeVisible();
    await expect(page.locator(".reader")).toHaveCount(0);
  });

  test(`Video Item centred Play is visible at rest and keyboard accessible at ${width}`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 900 });
    await stubYouTube(page);
    const { cell } = await openGrid(page, "youtube");
    const play = cell.getByRole("button", {
      name: "Play Image article",
      exact: true,
    });
    await page.mouse.move(1, 1);
    await expect(play).toBeVisible();
    await expect(play).toHaveCSS("opacity", "0.65");
    await expectPlayAboveTitle(
      cell,
      play,
      width < phoneViewportMaxWidth ? "band" : "photo",
    );
    await cell.hover();
    await expect(play).toHaveCSS("opacity", "1");
    await expect(cell.locator(".peek-pill")).toHaveCount(0);
    await expect(cell.getByRole("button", { name: /^Play/ })).toHaveCount(1);
    if (width === 1280)
      await expect
        .poll(async () => {
          const [cellBox, actions] = await Promise.all([
            cell.boundingBox(),
            cell.locator(".cell-actions").boundingBox(),
          ]);
          // A zero-size box would pass the bound (#57).
          return cellBox?.width && actions?.width
            ? actions.x - cellBox.x
            : "missing";
        })
        .toBeLessThan(12);
    await play.focus();
    await page.keyboard.press("Shift+Tab");
    await page.keyboard.press("Tab");
    await expect(play).toBeFocused();
    await expect(play).toHaveCSS("outline-style", "solid");
    await page.keyboard.press("Enter");
    await expect(page.locator(".video-stage iframe")).toBeVisible();
    await expect(page.locator(".reader")).toHaveCount(0);
  });
}

for (const width of [1280, 390]) {
  test(`video cell appearance at rest and hover at ${width}`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 900 });
    const { cell } = await openGrid(page, "youtube");
    await cell.hover();
    await page.evaluate(() => {
      if (document.activeElement instanceof HTMLElement)
        document.activeElement.blur();
    });
    await page.mouse.move(1, 1);
    await cell.screenshot({
      path: `/tmp/sema-video-centred-${process.env.VIDEO_SCREENSHOT_PHASE || "after"}-${width}-rest.png`,
    });
    await cell.hover();
    await cell.screenshot({
      path: `/tmp/sema-video-centred-${process.env.VIDEO_SCREENSHOT_PHASE || "after"}-${width}-hover.png`,
    });
  });
}

test.describe("touch video Play", () => {
  test.use({
    viewport: { width: 390, height: 844 },
    isMobile: true,
    hasTouch: true,
  });
  for (const gesture of ["tap", "hold"]) {
    test(`centred Play stays visible on touch and ${gesture} only opens Peek`, async ({
      page,
    }) => {
      await stubYouTube(page);
      const { cell } = await openGrid(page, "youtube");
      const play = cell.getByRole("button", {
        name: "Play Image article",
        exact: true,
      });
      await expect(play).toBeVisible();
      await expect(play).toHaveCSS("opacity", "1");
      await expect(cell.locator(".peek-pill")).toHaveCount(0);
      // Touch the Play button where it rests, not where it sat before.
      await expectPlayAboveTitle(cell, play, "band");
      if (gesture === "tap") await play.tap();
      else {
        const box = await play.boundingBox();
        if (!box) throw new Error("Missing Play bounds");
        const session = await page.context().newCDPSession(page);
        await session.send("Input.dispatchTouchEvent", {
          type: "touchStart",
          touchPoints: [
            { x: box.x + box.width / 2, y: box.y + box.height / 2 },
          ],
        });
        // biome-ignore lint/plugin: the hold length is the input, past the long-press threshold.
        await page.waitForTimeout(650);
        await expect(cell).not.toHaveClass(/pressed/);
        await expect(page.locator(".action-sheet-layer")).toHaveCount(0);
        await expect(page.locator(".reader")).toHaveCount(0);
        await session.send("Input.dispatchTouchEvent", {
          type: "touchEnd",
          touchPoints: [],
        });
      }
      await expect(page.locator(".video-stage iframe")).toBeVisible();
      await expect(page.locator(".reader")).toHaveCount(0);
      await expect(page.locator(".action-sheet-layer")).toHaveCount(0);
      await expect(cell).not.toHaveClass(/is-read/);
    });
  }
});

for (const kind of ["youtube", "image"]) {
  test(`${kind} narrow thumbnails put feedback in More and wider thumbnails retain the action row`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    // A portrait thumbnail, so the M cell's band can't hold the full row: a
    // video cell has no Peek, so a landscape one's band holds it (#179).
    const { cell } = await openGrid(page, kind, false, "M", {
      lead: {
        media_url: "/media/e2e/lightbox-images/1.svg",
        media_w: 900,
        media_h: 1600,
      },
    });
    await cell.hover();
    await expect(cell.locator(".cell-actions button")).toHaveCount(1);
    const more = cell.getByRole("button", {
      name: "More actions",
      exact: true,
    });
    await more.click();
    const sheet = page.locator(".action-sheet-layer");
    await expect(sheet).toBeVisible();
    await expect(sheet.getByRole("button", { name: /Boost/ })).toBeVisible();
    await expect(sheet.getByRole("button", { name: /Bury/ })).toBeVisible();
    await expect(sheet.getByRole("button", { name: /Keep/ })).toBeVisible();
    await page.keyboard.press("Escape");
    const large = await openGrid(page, kind, false, "L");
    await large.cell.hover();
    await expect(large.cell.locator(".cell-actions button")).toHaveCount(4);
  });
}

// GLOSSARY.md: Keep avoids "archive" as a verb, and Unkeep "remove from
// archive" (#121, R18). Like Boost and Bury, its name carries its key and
// state, "Keep (f)" then "Kept (f to unkeep)", beside `aria-pressed` (#184).
test("a cell's Keep is named by its state and says whether it is pressed", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  const { cell } = await openGrid(page, "image", false, "L");
  // The fixture answers writes with an empty 204; Keep reads the new count.
  await page.route("**/api/items/peek/heart", (route) =>
    route.fulfill({ json: { heart_count: 1 } }),
  );
  await cell.hover();
  const keep = cell.locator('button[data-action="keep"]');
  await expect(keep).toHaveAttribute("aria-pressed", "false");
  await expect(keep).toHaveAccessibleName("Keep (f)");
  await expect(keep).toHaveAttribute("title", "Keep (f)");
  const answered = page.waitForResponse("**/api/items/peek/heart");
  await keep.click();
  // Pressed once the server has answered, not only optimistically.
  await answered;
  await expect(keep).toHaveAttribute("aria-pressed", "true");
  await expect(keep).toHaveAccessibleName("Kept (f to unkeep)");
  await expect(keep).toHaveAttribute("title", "Kept (f to unkeep)");
  await expect(cell.getByRole("button", { name: /archive/i })).toHaveCount(0);
});

test("installed phone peeks tint the status bar from the grid", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.emulateMedia({ colorScheme: "light" });
  await stubYouTube(page);
  // The light theme takes the dark scrim and tints (the Dark Frame Rule, #129).
  const scrim = ["rgb(6, 7, 8)", "rgb(6, 7, 8)"];

  await openGrid(page, "youtube");
  await simulateStatusBar(page, 47);
  await activateStandalone(page);
  // Video Peek has no top bar, so its scrim over the grid's chrome is on top.
  await page.keyboard.press("i");
  await expect(page.locator(".video-peek")).toBeVisible();
  expect(await rootTint(page)).toEqual(scrim);
  await page.keyboard.press("Escape");
  await expect(page.locator(".video-peek")).toHaveCount(0);

  await page.goto("about:blank");
  await openGrid(page);
  await simulateStatusBar(page, 47);
  await activateStandalone(page);
  await page.keyboard.press("i");
  await expect(page.locator(".lb-overlay")).toBeVisible();
  expect(await rootTint(page)).toEqual(["rgb(6, 7, 8)", "rgb(6, 7, 8)"]);
  await expect(page.locator(".lb-overlay")).toHaveAttribute("data-idle", "", {
    timeout: 4000,
  });
  expect(await rootTint(page)).toEqual(scrim);
});

/** Opens the image Peek from the grid, on the first of its three images. */
async function openTouchPeek(page: Page) {
  await openGrid(page);
  await page.keyboard.press("i");
  await expect(page.locator(".lb-counter")).toHaveText("1 / 3");
}

// Touch, not the layout, decides the gestures (#127): a phone on its side has
// the Peek's phone layout (#223) and a tablet its desktop one, and both swipe,
// pinch and drag.
for (const [device, viewport] of [
  ["phone", landscapePhone],
  ["larger phone", { width: 932, height: 430 }],
  ["tablet", landscapeTablet],
] as const)
  test.describe(`on a ${device} in landscape, at ${viewport.width}×${viewport.height}`, () => {
    test.use({ viewport, hasTouch: true });
    const middle = { x: viewport.width / 2, y: viewport.height / 2 };

    test("a swipe moves to the next image", async ({ page }) => {
      await openTouchPeek(page);
      await touchGesture(page, [
        line(
          { x: middle.x + 240, y: middle.y },
          { x: middle.x - 240, y: middle.y },
        ),
      ]);
      await expect(page.locator(".lb-counter")).toHaveText("2 / 3");
    });

    test("a pinch zooms", async ({ page }) => {
      await openTouchPeek(page);
      const overlay = page.locator(".lb-overlay");
      await expect(overlay).not.toHaveAttribute("data-zoom");
      await touchGesture(page, [
        line(
          { x: middle.x - 35, y: middle.y },
          { x: middle.x - 70, y: middle.y },
        ),
        line(
          { x: middle.x + 35, y: middle.y },
          { x: middle.x + 70, y: middle.y },
        ),
      ]);
      await expect(overlay).toHaveAttribute("data-zoom", "");
    });

    test("a double-tap zooms", async ({ page }) => {
      await openTouchPeek(page);
      const overlay = page.locator(".lb-overlay");
      await touchGesture(page, [[middle]]);
      await touchGesture(page, [[middle]]);
      await expect(overlay).toHaveAttribute("data-zoom", "");
    });

    test("a drag down closes the Peek", async ({ page }) => {
      await openTouchPeek(page);
      await touchGesture(page, [
        line({ x: middle.x, y: 100 }, { x: middle.x, y: 260 }),
      ]);
      await expect(page.locator(".lb-overlay")).toHaveCount(0);
    });
  });

// The installed app on its side: 47px notch and corner insets either side, under
// the Peek's phone layout by width and by height, and its desktop one.
for (const viewport of [
  { width: phoneViewportMaxWidth - 1, height: landscapePhone.height },
  landscapePhone,
  landscapeTablet,
])
  test.describe(`under touch at ${viewport.width}×${viewport.height}`, () => {
    test.use({ viewport, hasTouch: true });

    test("every Peek control lies inside the side safe area", async ({
      page,
    }) => {
      const inset = 47;
      await openTouchPeek(page);
      await simulateSafeArea(page, { left: inset, right: inset });
      const overlay = page.locator(".lb-overlay");
      await animationsFinished(overlay, { subtree: true });
      await expect
        .poll(() =>
          overlay.evaluate((dialog, inset) => {
            const outside: string[] = [];
            for (const control of dialog.querySelectorAll<HTMLElement>(
              "button, .lb-counter, .lb-caption p",
            )) {
              const box = control.getBoundingClientRect();
              if (!box.width || !box.height) continue;
              if (box.left < inset || box.right > innerWidth - inset)
                outside.push(
                  `${control.getAttribute("aria-label") ?? control.className} ${Math.round(box.left)}–${Math.round(box.right)}`,
                );
            }
            return outside;
          }, inset),
        )
        .toEqual([]);
    });
  });

// The Signal line shows and hides by the copy's padding alone, which moves
// the title and once left the Play where it was, over the title (#186).
test("a video's Play follows its title as the Signal line comes and goes", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 844 });
  const { cell } = await openGrid(page, "youtube");
  const play = cell.locator(".video-play");
  const line = cell.locator(".why-hint.has-signal");
  await expectPlayAboveTitle(cell, play, "photo");
  await page.keyboard.press("+");
  await expect(line).toBeVisible();
  // The raised title leaves less than the Play and its air.
  await expectPlayAboveTitle(cell, play, "band");
  await page.keyboard.press("+");
  await expect(line).toHaveCount(0);
  await expectPlayAboveTitle(cell, play, "photo");
});
