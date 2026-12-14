import { phoneViewportMaxWidth } from "../src/viewport";
import {
  animationsFinished,
  animationTimeline,
  startedAnimations,
} from "./animations";
import { tabTo } from "./focus";
import { openReader } from "./reader";
import { activateStandalone, rootTint, simulateStatusBar } from "./standalone";
import { expect, type Page, test } from "./test";

for (const width of [1280, 390]) {
  test(`reader lightbox navigation, history and focus at ${width}px`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 844 });
    await page.emulateMedia({ colorScheme: "dark" });
    await page.goto("/e2e/header-fixture.html?view=reader&lightbox=1");
    const images = page.locator(".article-body img.lb-openable");
    await expect(images).toHaveCount(3);
    await images.first().scrollIntoViewIfNeeded();
    await images.first().click();
    const lightbox = page.locator(".lb-overlay");
    await expect(lightbox).toBeVisible();
    await expect(page.locator("#root")).toHaveAttribute("inert", "");
    await expect(page.locator(".lb-counter")).toHaveText("1 / 3");
    if (width === 1280)
      await expect(
        page.getByRole("button", { name: "Previous image", exact: true }),
      ).toHaveAttribute("aria-disabled", "true");
    // Space and Enter press the focused control, and v opens the original.
    for (const key of ["n", "p", "PageDown", "PageUp", "+", "-", "f", "r", "c"])
      await page.keyboard.press(key);
    await expect(page.locator(".lb-counter")).toHaveText("1 / 3");
    await page.keyboard.press("j");
    await expect(page.locator(".lb-counter")).toHaveText("2 / 3");
    await expect(page.locator(".lb-frame .lb-image").first()).toHaveAttribute(
      "src",
      /\/2\.svg$/,
    );
    await page.keyboard.press("k");
    await expect(page.locator(".lb-counter")).toHaveText("1 / 3");
    await page.keyboard.press("End");
    await expect(page.locator(".lb-counter")).toHaveText("3 / 3");
    await page.keyboard.press("j");
    await expect(page.locator(".lb-counter")).toHaveText("3 / 3");
    if (width === 1280)
      await expect(
        page.getByRole("button", { name: "Next image", exact: true }),
      ).toHaveAttribute("aria-disabled", "true");
    await page.keyboard.press("Home");
    await page.keyboard.press("Tab");
    await expect
      .poll(() =>
        page.evaluate(() => !!document.activeElement?.closest(".lb-overlay")),
      )
      .toBe(true);
    // The image and the bars settle for the screenshot; the Tabbed-to
    // control's Tooltip (#219) fades in after a delay that animation stress
    // stretches past the poll.
    await animationsFinished(page.locator(".lb-frame"));
    await animationsFinished(page.locator(".lb-top"));
    await page.screenshot({ path: `/tmp/sema-lightbox-${width}.png` });
    await page.keyboard.press("Escape");
    await expect(lightbox).toHaveCount(0);
    await expect(openReader(page)).toBeVisible();
    await expect(images.first()).toBeFocused();
    if (width === 390) {
      await images.first().press("Enter");
      await expect(lightbox).toBeVisible();
      await page.goBack();
      await expect(lightbox).toHaveCount(0);
      await expect(openReader(page)).toBeVisible();
      await expect(images.first()).toBeFocused();
    }
    await page.keyboard.press("Escape");
    await expect(page.locator(".reader")).toHaveCount(0);
  });
}

// The reader's Peek follows the grid Peek's policy (input-modality.ts):
// a pointer grows it from its image and shrinks it back, a key opens and
// closes it in place. Written like grid-lightbox's `the image Peek moves for
// a pointer, not a key`: each step holds the animation timeline, so its polls
// read the first frame of whatever it started, and a close is read in the
// microtask after the task that closed it, where a Peek leaving in place
// has already unmounted and one that animates is still waiting out its shrink.
test("the reader's Peek moves for a pointer, not a key", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 844 });
  await page.goto("/e2e/header-fixture.html?view=reader&lightbox=1");
  const hold = await animationTimeline(page);
  const origin = page.locator(".article-body img.lb-openable").first();
  await origin.scrollIntoViewIfNeeded();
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
  // The frame's painted box against the article's image, which a growing
  // open starts from.
  const offOrigin = () =>
    page.evaluate(() => {
      const frame = document.querySelector(".lb-frame");
      const from = document.querySelector(".article-body img.lb-openable");
      if (!frame || !from) return "missing the frame or the article's image";
      const box = frame.getBoundingClientRect();
      const image = from.getBoundingClientRect();
      return [
        box.left - image.left,
        box.top - image.top,
        box.width - image.width,
        box.height - image.height,
      ].map((value) => Math.round(value) || 0);
    });
  const watchClose = () =>
    page.evaluate(() => {
      const record = window as Window & { lightboxLingered?: boolean };
      record.lightboxLingered = undefined;
      const observer = new MutationObserver((records) => {
        observer.disconnect();
        record.lightboxLingered = records[0].target.isConnected;
      });
      observer.observe(document.body, {
        subtree: true,
        attributeFilter: ["data-closing"],
      });
    });
  const lingered = () =>
    page.evaluate(
      () =>
        (window as Window & { lightboxLingered?: boolean }).lightboxLingered,
    );

  await hold(true);
  await origin.focus();
  await origin.press("Enter");
  await expect(overlay).toBeVisible();
  await expect.poll(offFinal).toEqual([0, 0, 0, 0]);
  await expect.poll(opacity).toBe("1");
  // Only the sharp image's fade as it loads, which is no motion of the
  // Peek's.
  await expect
    .poll(() => startedAnimations(overlay, { except: [".lb-sharp"] }))
    .toEqual([]);
  // Only the caption a key opens on arrives in place: the next image's
  // caption still crossfades in (an unclassed <p>) as a key reaches it.
  await page.keyboard.press("j");
  await expect(page.locator(".lb-counter")).toHaveText("2 / 3");
  await expect
    .poll(() => startedAnimations(page.locator(".lb-caption")))
    .toContain("lb-fade on .");
  await watchClose();
  await page.keyboard.press("Escape");
  await expect.poll(lingered).toBe(false);
  await expect(overlay).toHaveCount(0);
  await expect(origin).toBeFocused();

  await origin.click();
  await expect(overlay).toBeVisible();
  await expect.poll(offOrigin).toEqual([0, 0, 0, 0]);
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
  await expect(origin).toBeFocused();
});

// The reader's Peek names itself by the Item and image too, and a caption
// describes the image rather than naming the Peek (#132).
test("the reader's Peek's accessible names", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 844 });
  await page.route("**/reader-body.html", (route) =>
    route.fulfill({
      contentType: "text/html",
      body: '<img src="/media/e2e/lightbox-images/1.svg" width="1600" height="1000" alt=""><figure><img src="/media/e2e/lightbox-images/2.svg" width="1600" height="1000" alt="A cable ship"><figcaption>The repair ship at anchor</figcaption></figure>',
    }),
  );
  await page.goto("/e2e/header-fixture.html?view=reader&lightbox=1");
  await page.locator(".lb-openable").first().click();
  const dialog = page.getByRole("dialog", { name: /image 1 of 2/ });
  await expect(dialog).toMatchAriaSnapshot(`
    - dialog "Undersea cable repairs are taking three times longer than a decade ago, image 1 of 2":
      - button "Previous image" [disabled]
      - button "Next image"
      - banner:
        - text: 1 / 2
        - button "Open original"
        - button "Close Peek"
  `);
  await expect(dialog.getByRole("button", { name: /zone|reader/ })).toHaveCount(
    0,
  );
  await page.keyboard.press("j");
  const second = page.getByRole("dialog", { name: /image 2 of 2/ });
  await expect(second).toMatchAriaSnapshot(`
    - dialog "Undersea cable repairs are taking three times longer than a decade ago, image 2 of 2":
      - img "A cable ship"
  `);
  await expect(second).toHaveAccessibleDescription("The repair ship at anchor");
});

test("desktop zoom, help, body failure and inline keyboard entry", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 844 });
  await page.goto("/e2e/header-fixture.html?view=reader&lightbox=1");
  const origin = page.locator(".lb-openable").first();
  await origin.scrollIntoViewIfNeeded();
  await origin.focus();
  await origin.press("Space");
  const overlay = page.locator(".lb-overlay");
  await expect(overlay).toBeVisible();
  await expect(page.locator(".lb-progress")).toHaveCount(0);
  await expect(page.locator(".lb-soft")).toHaveCount(0);
  await page.keyboard.press("z");
  await expect(overlay).toHaveAttribute("data-zoom", "");
  await expect(page.locator(".lb-ratio")).toHaveText("1:1");
  await expect(page.locator(".lb-zone")).toHaveCount(0);
  await page.keyboard.press("j");
  await expect(overlay).not.toHaveAttribute("data-zoom", "");
  await page.keyboard.press("?");
  const card = page.getByRole("region", { name: "Image keyboard help" });
  await expect(card).toBeVisible();
  await expect(
    card.locator("div", { hasText: "Open image original" }).locator("kbd"),
  ).toHaveText("v");
  await expect(card).not.toContainText("Reader keys");
  await page.keyboard.press("Escape");
  await expect(card).toHaveCount(0);
  await expect(overlay).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(overlay).toHaveCount(0);
  await expect(origin).toBeFocused();
  // An image that has already failed loses its pill and can't open (#207), so
  // the Peek opens on one still loading, which then fails.
  let failImage = () => {};
  const failing = new Promise<void>((resolve) => {
    failImage = resolve;
  });
  await page.route("**/lightbox-images/1.svg", async (route) => {
    await failing;
    await route.abort();
  });
  await page.reload();
  await page.locator(".lb-openable").first().click();
  await expect(overlay).toBeVisible();
  failImage();
  await expect(page.locator(".lb-failure")).toContainText(
    "Image could not be loaded",
  );
  await expect(page.locator(".lb-failure button")).toHaveText("Open original");
});

test("Enter presses the focused control in the reader's Peek", async ({
  page,
  context,
}) => {
  await page.setViewportSize({ width: 1280, height: 844 });
  await page.goto("/e2e/header-fixture.html?view=reader&lightbox=1");
  const opened: string[] = [];
  context.on("page", (popup) => opened.push(popup.url()));
  const origin = page.locator(".lb-openable").first();
  await origin.scrollIntoViewIfNeeded();
  await origin.focus();
  await origin.press("Enter");
  const overlay = page.locator(".lb-overlay");
  const zoomIn = page.getByRole("button", { name: "Zoom in", exact: true });
  await expect(zoomIn).toBeVisible();
  await tabTo(page, zoomIn);
  await page.keyboard.press("Enter");
  await expect(overlay).toHaveAttribute("data-zoom", "");
  // A page v opens arrives after any Enter opened, so none came before it.
  const popup = context.waitForEvent("page");
  await page.keyboard.press("v");
  await (await popup).waitForURL(/\/lightbox-images\/1\.svg$/);
  expect(opened).toHaveLength(1);
});

test("phone paging flips the counter mid-swipe and downward drag dismisses", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/e2e/header-fixture.html?view=reader&lightbox=1");
  const origin = page.locator(".lb-openable").first();
  await origin.click();
  const overlay = page.locator(".lb-overlay");
  await expect(overlay).toBeVisible();
  await page.mouse.move(310, 420);
  await page.mouse.down();
  await page.mouse.move(60, 420, { steps: 8 });
  await expect(page.locator(".lb-counter")).toHaveText("2 / 3");
  await page.mouse.up();
  await expect(page.locator(".lb-caption")).toContainText("view 2");
  await page.mouse.move(195, 400);
  await page.mouse.down();
  await page.mouse.move(195, 550, { steps: 8 });
  await page.mouse.up();
  await expect(overlay).toHaveCount(0);
  await expect(origin).toBeFocused();
  await expect(openReader(page)).toBeVisible();
});

test("phone swipe handoff keeps the incoming image centred in both directions", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/e2e/header-fixture.html?view=reader&lightbox=1");
  await page.locator(".lb-openable").first().click();
  const frame = page.locator(".lb-frame");
  await animationsFinished(frame);
  for (const [start, end, image] of [
    [310, 60, "2.svg"],
    [60, 310, "1.svg"],
  ] as const) {
    await page.mouse.move(start, 420);
    await page.mouse.down();
    await page.mouse.move(end, 420, { steps: 8 });
    const [samples] = await Promise.all([
      frame.evaluate(async (element, target) => {
        const positions: number[] = [];
        const until = performance.now() + 650;
        while (performance.now() < until) {
          await new Promise(requestAnimationFrame);
          if (element.querySelector("img")?.src.endsWith(target)) {
            const rect = element.getBoundingClientRect();
            positions.push(rect.left + rect.width / 2 - innerWidth / 2);
          }
        }
        return positions;
      }, image),
      page.mouse.up(),
    ]);
    expect(samples.length).toBeGreaterThan(5);
    expect(Math.max(...samples.map(Math.abs))).toBeLessThan(1);
  }
});

test("lead quality swap preserves geometry and failures retain the soft image", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 844 });
  let release = () => {};
  const pending = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route("**/reader-media/*.svg", async (route) => {
    if (route.request().url().endsWith("-2000.svg")) await pending;
    await route.fulfill({
      contentType: "image/svg+xml",
      body: '<svg xmlns="http://www.w3.org/2000/svg" width="2000" height="1125"><path fill="#52697c" d="M0 0h2000v1125H0z"/></svg>',
    });
  });
  await page.goto(
    "/e2e/header-fixture.html?view=reader&lightbox=1&media=image",
  );
  const lead = page.locator(".article-lead");
  await expect
    .poll(() =>
      lead.evaluate((image) => (image as HTMLImageElement).naturalWidth),
    )
    .toBeGreaterThan(0);
  await lead.click();
  await expect(page.locator(".lb-progress")).toHaveCount(1);
  const geometry = await page.locator(".lb-frame").getAttribute("style");
  release();
  await expect(page.locator(".lb-sharp")).toHaveCount(1);
  await expect(page.locator(".lb-progress")).toHaveCount(0);
  await expect(page.locator(".lb-frame")).toHaveAttribute(
    "style",
    geometry ?? "",
  );
  await page.keyboard.press("Escape");
  await expect(page.locator(".lb-overlay")).toHaveCount(0);
  await page.route("**/*-2000.svg", (route) => route.abort());
  await lead.click();
  await expect(page.locator(".lb-progress")).toHaveCount(0);
  await expect(page.locator(".lb-soft")).toHaveCount(1);
  await expect(page.locator(".lb-failure")).toHaveCount(0);
});

test("phone pinch and double tap zoom while navigation stays suspended", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/e2e/header-fixture.html?view=reader&lightbox=1");
  await page.locator(".lb-openable").first().click();
  const session = await page.context().newCDPSession(page);
  const touch = async (
    type: "touchStart" | "touchMove" | "touchEnd",
    points: { x: number; y: number; id: number }[],
  ) => session.send("Input.dispatchTouchEvent", { type, touchPoints: points });
  await touch("touchStart", [
    { x: 160, y: 420, id: 0 },
    { x: 230, y: 420, id: 1 },
  ]);
  await touch("touchMove", [
    { x: 125, y: 420, id: 0 },
    { x: 265, y: 420, id: 1 },
  ]);
  await touch("touchEnd", []);
  await expect(page.locator(".lb-counter")).toHaveText("1 / 3 · 2.0×");
  await page.mouse.move(300, 420);
  await page.mouse.down();
  await page.mouse.move(40, 420, { steps: 8 });
  await page.mouse.up();
  await expect(page.locator(".lb-counter")).toHaveText("1 / 3 · 2.0×");
  await page.keyboard.press("j");
  await expect(page.locator(".lb-counter")).toHaveText("2 / 3");
  // A double-tap fills the upright screen's height with a 16:10 image, 3.9×,
  // since that is more than 2× (#130).
  await page.mouse.dblclick(195, 420);
  await expect(page.locator(".lb-counter")).toHaveText("2 / 3 · 3.9×");
});

test("single-image reduced-motion view omits navigation and returns focus", async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: "reduce", colorScheme: "light" });
  await page.route("**/reader-body.html", (route) =>
    route.fulfill({
      contentType: "text/html",
      body: '<img src="/media/e2e/lightbox-images/1.svg" width="1600" height="1000" alt="Only image">',
    }),
  );
  await page.goto("/e2e/header-fixture.html?view=reader&lightbox=1");
  const origin = page.locator(".lb-openable");
  await origin.click();
  await expect(page.locator(".lb-counter, .lb-zone, .lb-dots")).toHaveCount(0);
  await page.keyboard.press("j");
  await expect(page.locator(".lb-image")).toHaveAttribute("alt", "Only image");
  await page.keyboard.press("Escape");
  await expect(origin).toBeFocused();
});

test("filmstrip keeps the selection visible and survives phone chrome idle", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.route("**/reader-body.html", (route) =>
    route.fulfill({
      contentType: "text/html",
      body: Array.from(
        { length: 12 },
        (_, index) =>
          `<img src="/media/e2e/lightbox-images/1.svg?image=${index}" width="1600" height="1000" alt="Image ${index + 1}">`,
      ).join(""),
    }),
  );
  await page.goto("/e2e/header-fixture.html?view=reader&lightbox=1");
  await page.locator(".lb-openable").first().click();
  await expect(page.locator(".lb-strip button")).toHaveCount(12);
  await page.keyboard.press("End");
  await expect(page.locator(".lb-strip button").last()).toHaveAttribute(
    "aria-current",
    "true",
  );
  await expect(page.locator(".lb-strip button").last()).toBeInViewport();
  await expect(page.locator(".lb-overlay")).toHaveAttribute("data-idle", "", {
    timeout: 4000,
  });
  await expect(page.locator(".lb-counter")).toHaveCSS("opacity", "0.6");
});

test("unloaded body images remain reachable from the first image", async ({
  page,
}) => {
  let release = () => {};
  const pending = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route("**/lightbox-images/2.svg", async (route) => {
    await pending;
    await route.continue();
  });
  await page.route("**/reader-body.html", (route) =>
    route.fulfill({
      contentType: "text/html",
      body: '<img src="/media/e2e/lightbox-images/1.svg" width="1600" height="1000" alt="First"><p>Later image, still loading:</p><img src="/media/e2e/lightbox-images/2.svg" alt="Later">',
    }),
  );
  await page.goto("/e2e/header-fixture.html?view=reader&lightbox=1", {
    waitUntil: "domcontentloaded",
  });
  const images = page.locator(".article-body img");
  await expect(images).toHaveCount(2);
  await expect
    .poll(() =>
      images
        .first()
        .evaluate((image) => (image as HTMLImageElement).naturalWidth),
    )
    .toBeGreaterThan(0);
  await expect(images.nth(1)).toHaveClass("lb-openable");
  await images.first().click();
  await expect(page.locator(".lb-counter")).toHaveText("1 / 2");
  release();
  await page.keyboard.press("j");
  await expect(page.locator(".lb-frame .lb-image").first()).toHaveAttribute(
    "src",
    /\/2\.svg$/,
  );
  await expect
    .poll(() =>
      page
        .locator(".lb-frame .lb-image")
        .first()
        .evaluate((image) => (image as HTMLImageElement).naturalWidth),
    )
    .toBeGreaterThan(0);
});

for (const width of [1280, 390]) {
  test(`linked cached image opens without navigation at ${width}px`, async ({
    page,
    context,
  }) => {
    await page.setViewportSize({ width, height: 844 });
    await page.route("**/reader-body.html", (route) =>
      route.fulfill({
        contentType: "text/html",
        body: '<a href="https://publisher.example/original.JPG?1788861996" target="_blank" rel="noopener noreferrer"><img src="/media/e2e/lightbox-images/1.svg" width="1600" height="1000" alt="Linked image"></a>',
      }),
    );
    await context.route("https://publisher.example/**", (route) =>
      route.fulfill({
        contentType: "text/html",
        body: "Original image destination",
      }),
    );
    await page.goto("/e2e/header-fixture.html?view=reader&lightbox=1");
    const image = page.locator(".article-body img");
    await expect(image).toHaveClass("lb-openable");
    const popups: unknown[] = [];
    page.on("popup", (popup) => popups.push(popup));
    const pagesBefore = context.pages().length;
    await image.click();
    await expect(page.locator(".lb-overlay")).toBeVisible();
    await expect(page.locator(".lb-image")).toHaveAttribute(
      "src",
      /\/media\/e2e\/lightbox-images\/1.svg$/,
    );
    // Give any default anchor navigation time to create its target before asserting.
    await page.keyboard.press("Escape");
    await expect(page.locator(".lb-overlay")).toHaveCount(0);
    expect(popups).toHaveLength(0);
    expect(context.pages()).toHaveLength(pagesBefore);
    await expect(image).toBeFocused();
    for (const key of ["Enter", "Space"]) {
      await image.press(key);
      await expect(page.locator(".lb-overlay")).toBeVisible();
      await page.keyboard.press("Escape");
      await expect(page.locator(".lb-overlay")).toHaveCount(0);
    }
    expect(popups).toHaveLength(0);
    const popupPromise = context.waitForEvent("page");
    await image.click({ modifiers: ["ControlOrMeta"] });
    const popup = await popupPromise;
    await expect(popup).toHaveURL(
      "https://publisher.example/original.JPG?1788861996",
    );
    await expect(page.locator(".lb-overlay")).toHaveCount(0);
    await popup.close();
    const middlePromise = context.waitForEvent("page");
    await image.click({ button: "middle" });
    const middle = await middlePromise;
    await expect(middle).toHaveURL(
      "https://publisher.example/original.JPG?1788861996",
    );
    await expect(page.locator(".lb-overlay")).toHaveCount(0);
  });
}

test("page links, mixed-content links and media cards retain native navigation", async ({
  page,
  context,
}) => {
  await page.route("**/reader-body.html", (route) =>
    route.fulfill({
      contentType: "text/html",
      body: '<a href="https://publisher.example/article.html" target="_blank"><img src="/media/e2e/lightbox-images/1.svg" width="1600" height="1000" alt="Page link"></a><a href="https://publisher.example/photo.jpg">Read more<img src="/media/e2e/lightbox-images/2.svg" width="1600" height="1000"></a><a class="media-card" href="https://publisher.example/photo.jpg"><img src="/media/e2e/lightbox-images/3.svg" width="1600" height="1000"></a>',
    }),
  );
  await context.route("https://publisher.example/**", (route) =>
    route.fulfill({ contentType: "text/html", body: "Article destination" }),
  );
  await page.goto("/e2e/header-fixture.html?view=reader&lightbox=1");
  const images = page.locator(".article-body img");
  await expect(images).toHaveCount(3);
  await expect(
    page.locator(".lb-openable, .lb-inline, .lb-hover-pill"),
  ).toHaveCount(0);
  for (const image of await images.all())
    await expect(image).not.toHaveAttribute("tabindex");
  const popupPromise = context.waitForEvent("page");
  await images.first().click();
  const popup = await popupPromise;
  await expect(popup).toHaveURL("https://publisher.example/article.html");
  await expect(page.locator(".lb-overlay")).toHaveCount(0);
});

async function serveRedditMedia(page: Page) {
  await page.route("**/media/e2e/reader-media/*.svg", (route) =>
    route.fulfill({
      contentType: "image/svg+xml",
      body: '<svg xmlns="http://www.w3.org/2000/svg" width="640" height="360"><path fill="#52697c" d="M0 0h640v360H0z"/></svg>',
    }),
  );
}

for (const width of [1280, 390]) {
  test(`stored Reddit image opens the lightbox at ${width}px`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 844 });
    await serveRedditMedia(page);
    await page.goto("/e2e/header-fixture.html?view=reader&reddit=image");
    const card = page.locator(".reddit-image-card");
    const image = card.locator("img");
    await expect(image).toHaveClass(/lb-openable/);
    await expect(card.locator(".lb-hover-pill")).toHaveCount(1);
    await expect(card.locator("a.reddit-provider-strip")).toHaveAttribute(
      "href",
      "https://i.redd.it/fixture.png",
    );
    await expect(card.locator("a.reddit-provider-strip")).toHaveAttribute(
      "target",
      "_blank",
    );
    let popupOpened = false;
    page.on("popup", () => {
      popupOpened = true;
    });
    await image.click();
    await expect(page.locator(".lb-overlay")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.locator(".lb-overlay")).toHaveCount(0);
    await expect(openReader(page)).toBeVisible();
    expect(popupOpened).toBe(false);
    await page.screenshot({ path: `/tmp/sema-reddit-lightbox-${width}.png` });
  });

  test(`Reddit link card keeps click-through at ${width}px`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 844 });
    await serveRedditMedia(page);
    await page.goto("/e2e/header-fixture.html?view=reader&reddit=link");
    const card = page.locator("a.reddit-media-card");
    await expect(card).toHaveAttribute("href", "https://i.redd.it/fixture.png");
    await expect(card).toHaveAttribute("target", "_blank");
    await expect(card.locator("img")).toBeVisible();
    await expect(card.locator(".lb-openable, .lb-hover-pill")).toHaveCount(0);
  });
}

test("Reddit decode failure removes the lead affordance before external load", async ({
  page,
}) => {
  await page.addInitScript(() => {
    HTMLImageElement.prototype.decode = function () {
      if (this.closest(".lb-lead-host")) {
        return new Promise((_, reject) => {
          window.addEventListener(
            "fail-reddit-decode",
            () => reject(new Error("decode failed")),
            { once: true },
          );
        });
      }
      return Promise.resolve();
    };
  });
  let releaseExternal = () => {};
  const externalPending = new Promise<void>((resolve) => {
    releaseExternal = resolve;
  });
  await page.route("https://i.redd.it/**", async (route) => {
    await externalPending;
    await route.abort();
  });
  await serveRedditMedia(page);
  await page.goto("/e2e/header-fixture.html?view=reader&reddit=image");
  const card = page.locator(".reddit-image-card");
  await expect(card.locator("img.lb-openable")).toBeVisible();
  await page.evaluate(() =>
    window.dispatchEvent(new Event("fail-reddit-decode")),
  );
  await expect(card.locator("a .reddit-full-image")).toHaveAttribute(
    "src",
    "https://i.redd.it/fixture.png",
  );
  await expect(
    card.locator(".lb-lead-host, .lb-openable, .lb-hover-pill"),
  ).toHaveCount(0);
  releaseExternal();
  await expect(card.locator(".reddit-image-unavailable")).toBeVisible();
  await expect(
    card.locator(".lb-lead-host, .lb-openable, .lb-hover-pill"),
  ).toHaveCount(0);
  await expect(card.locator("a").first()).toHaveAttribute(
    "href",
    "https://i.redd.it/fixture.png",
  );
});

for (const width of [390, 1280]) {
  test(`the Peek stays dark in the light theme at ${width}px`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 844 });
    await page.emulateMedia({ colorScheme: "light" });
    await page.goto("/e2e/header-fixture.html?view=reader&lightbox=1");
    await page.locator(".lb-openable").first().click();
    await expect(page.locator(".lb-overlay")).toBeVisible();
    const look = (selector: string) =>
      page
        .locator(selector)
        .first()
        .evaluate((element) => {
          const style = getComputedStyle(element);
          return {
            background: style.backgroundColor,
            color: style.color,
            height: element.getBoundingClientRect().height,
          };
        });
    if (width < phoneViewportMaxWidth) {
      for (const bar of [".lb-top", ".lb-caption"])
        expect((await look(bar)).background, bar).toBe("rgba(6, 7, 8, 0.72)");
    } else {
      expect(await look(".lb-actions .lb-control:not(.lb-close)")).toEqual({
        background: "rgba(23, 24, 26, 0.72)",
        color: "rgb(199, 204, 211)",
        height: 44,
      });
    }
    // The scrim and the `?` card are the same dark in either theme: the paper
    // never shows through, and the card's close keeps its glyph (#129).
    await page.keyboard.press("?");
    await expect(page.locator(".lb-help")).toBeVisible();
    const frame = () =>
      page.evaluate(() => {
        const colour = (
          selector: string,
          property: "backgroundColor" | "color",
        ) => {
          const element = document.querySelector(selector);
          return element ? getComputedStyle(element)[property] : "";
        };
        return {
          scrim: colour(".lb-scrim", "backgroundColor"),
          card: colour(".lb-help", "backgroundColor"),
          text: colour(".lb-help", "color"),
          close: colour(".lb-help header button", "backgroundColor"),
          glyph: colour(".lb-help header button svg", "color"),
          barGlyph: colour(".lb-actions .lb-close svg", "color"),
        };
      });
    const dark = {
      scrim: "rgb(6, 7, 8)",
      card: "rgb(23, 24, 26)",
      text: "rgb(244, 242, 238)",
      close: "rgba(23, 24, 26, 0.72)",
      glyph: "rgb(168, 174, 182)",
      barGlyph: "rgb(168, 174, 182)",
    };
    expect(await frame()).toEqual(dark);
    await page.emulateMedia({ colorScheme: "dark" });
    expect(await frame()).toEqual(dark);
  });
}

test("installed phone lightbox clears the edge blur and tints the status bar", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.emulateMedia({ colorScheme: "light" });
  await page.goto("/e2e/header-fixture.html?view=reader&lightbox=1");
  await simulateStatusBar(page, 47);
  await activateStandalone(page);
  await page.locator(".lb-openable").first().click();
  const overlay = page.locator(".lb-overlay");
  // The light theme takes the dark scrim and tints (the Dark Frame Rule, #129).
  const bar = ["rgb(6, 7, 8)", "rgb(6, 7, 8)"];
  const scrim = ["rgb(6, 7, 8)", "rgb(6, 7, 8)"];

  // Controls sit below the strongest part of the blur, which takes the bar's colour.
  await expect
    .poll(() =>
      page
        .locator(".lb-top")
        .evaluate((top) => top.getBoundingClientRect().height),
    )
    .toBe(44 + 47 + 16);
  expect(await rootTint(page)).toEqual(bar);

  // Once the controls idle away, the bare scrim over the reader is on top.
  await expect(overlay).toHaveAttribute("data-idle", "", { timeout: 4000 });
  expect(await rootTint(page)).toEqual(scrim);

  // Zoomed controls never idle away, so the bar tint holds.
  await page.mouse.dblclick(195, 422);
  await expect(overlay).toHaveAttribute("data-zoom", "");
  await expect(overlay).toHaveAttribute("data-idle", "", { timeout: 4000 });
  expect(await rootTint(page)).toEqual(bar);
});

test("lightbox fits images to an overlay taller than the window", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/e2e/header-fixture.html?view=reader&lightbox=1");
  // Installed iOS apps size the overlay to the screen, past innerHeight.
  await page.addStyleTag({
    content: ".lb-overlay { bottom: auto; height: calc(100vh + 62px); }",
  });
  await page.locator(".lb-openable").first().click();
  const frame = page.locator(".lb-frame");
  await expect
    .poll(async () => {
      const box = await frame.boundingBox();
      return box ? Math.round(box.y + box.height / 2) : 0;
    })
    .toBe((844 + 62) / 2);
});

test("phone filmstrip sits above a wrapping caption", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.route("**/reader-body.html", (route) =>
    route.fulfill({
      contentType: "text/html",
      body: Array.from(
        { length: 12 },
        (_, index) =>
          `<img src="/media/e2e/lightbox-images/1.svg?image=${index}" width="1600" height="1000" alt="A caption long enough to wrap onto a second line on a phone, image ${index + 1}">`,
      ).join(""),
    }),
  );
  await page.goto("/e2e/header-fixture.html?view=reader&lightbox=1");
  await page.locator(".lb-openable").first().click();
  await expect(page.locator(".lb-strip button")).toHaveCount(12);
  await expect
    .poll(async () => {
      const strip = await page.locator(".lb-strip").boundingBox();
      const caption = await page.locator(".lb-caption").boundingBox();
      return strip && caption ? caption.y - (strip.y + strip.height) : -1;
    })
    .toBeGreaterThanOrEqual(8);
});
