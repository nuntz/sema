import { openGrid } from "./grid-fixture";
import { openReader, touchReader as touch } from "./reader";
import { expect, type Page, test } from "./test";
import { line, touchFrames } from "./touch";

for (const standalone of [false, true]) {
  test(`reader leaves edge back gestures to the browser (standalone=${standalone})`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.addInitScript((standalone) => {
      Object.defineProperty(navigator, "standalone", { value: standalone });
    }, standalone);
    await page.goto("/e2e/header-fixture.html?view=reader&lightbox=1");
    const reader = page.locator(".reader");
    await expect(reader).toBeVisible();
    await touch(page, "touchstart", 10);
    // A native back swipe moves the whole webview. Moving the reader too
    // exposes its live grid beside the browser's snapshot of the same grid.
    const allowed = await touch(page, "touchmove", 170);
    await expect(reader).toHaveCSS("transform", "matrix(1, 0, 0, 1, 0, 0)");
    expect(allowed).toBe(true);
    await touch(page, "touchend", 170);
    await expect(reader).toBeVisible();
    await page.goBack();
    await expect(reader).toHaveCount(0);
  });
}

test("reader still follows interior swipes, cancels, and closes", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/e2e/header-fixture.html?view=reader&lightbox=1");
  const reader = page.locator(".reader");
  await expect(reader).toBeVisible();
  await touch(page, "touchstart", 60);
  expect(await touch(page, "touchmove", 180)).toBe(false);
  await expect(reader).toHaveCSS("transform", "matrix(1, 0, 0, 1, 120, 0)");
  await touch(page, "touchcancel", 180);
  await expect(reader).toHaveCSS("transform", "matrix(1, 0, 0, 1, 0, 0)");
  await touch(page, "touchstart", 60);
  await touch(page, "touchmove", 260);
  await touch(page, "touchend", 260);
  await expect(reader).toHaveCount(0);
});

// A touch that starts on content able to scroll sideways, such as a wide table
// or a `pre`, belongs to that content for the whole gesture, even once it
// reaches its edge, so the reader never takes it for a swipe (R1).
test.describe("a sideways drag on wide content", () => {
  test.use({ hasTouch: true });

  const cells = Array.from(
    { length: 8 },
    (_, index) => `<td>Column ${index + 1} value</td>`,
  ).join("");
  const body = `<p>Before the table.</p><table><tbody><tr>${cells}</tr><tr>${cells}</tr></tbody></table>${"<p>An ordinary paragraph of article text, long enough to take a swipe of its own.</p>".repeat(8)}`;

  /** Real touch input through CDP, which honours `touch-action` and scrolls. */
  async function drag(page: Page, y: number, from: number, to: number) {
    const session = await page.context().newCDPSession(page);
    const send = (type: "touchStart" | "touchMove" | "touchEnd", x?: number) =>
      session.send("Input.dispatchTouchEvent", {
        type,
        touchPoints: x === undefined ? [] : [{ x, y }],
      });
    await send("touchStart", from);
    for (let step = 1; step <= 8; step++)
      await send("touchMove", from + ((to - from) * step) / 8);
    await send("touchEnd");
    await session.detach();
  }

  test("scrolls that content, and keeps the Item and the reader", async ({
    page,
  }) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.setViewportSize({ width: 390, height: 844 });
    await openGrid(page, "body", false, "M", {
      second: "article",
      third: true,
      body,
    });
    await page.keyboard.press("Enter");
    const title = openReader(page).locator(".article h1");
    await expect(title).toHaveText("Image article");
    const table = openReader(page).locator(".article-body table");
    await expect
      .poll(() =>
        table.evaluate((element) => element.scrollWidth > element.clientWidth),
      )
      .toBe(true);
    // The second and third Items have a Lead Image, which moves the table down.
    const middle = () =>
      table.evaluate((element) => {
        const box = element.getBoundingClientRect();
        return box.top + box.height / 2;
      });
    const scrollLeft = () => table.evaluate((element) => element.scrollLeft);

    // Leftward, as a swipe to the next Item goes.
    await drag(page, await middle(), 320, 60);
    await expect.poll(scrollLeft).toBeGreaterThan(0);
    // One Next from here shows the second Item; had the drag gone Next too,
    // it would show the third.
    await page.keyboard.press("j");
    await expect(title).toHaveText("Other article");

    // Rightward, past the table's left edge, as a swipe closing the reader.
    await table.evaluate((element) => {
      element.scrollLeft = 120;
    });
    await expect.poll(scrollLeft).toBe(120);
    await drag(page, await middle(), 60, 360);
    await expect.poll(scrollLeft).toBe(0);
    // A reader the drag had closed would not move on to the third Item.
    await page.keyboard.press("j");
    await expect(title).toHaveText("Third article");
  });
});

// A swipe to Next commits by the rule a swipe to close does: on 35% of the
// width or on its speed as it lifts, so a slow, deliberate drag reaches Next
// as the same drag rightward closes (#204, R2-13). A second finger makes the
// touch the browser's, to pinch, so the swipe lets go of it (#204).
test.describe("a swipe to Next", () => {
  test.use({ hasTouch: true });

  const body =
    "<p>An ordinary paragraph of article text, long enough to take a swipe of its own.</p>".repeat(
      12,
    );

  async function openFirst(page: Page) {
    await page.clock.install();
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.setViewportSize({ width: 390, height: 844 });
    await openGrid(page, "body", false, "M", {
      second: "article",
      third: true,
      body,
    });
    await page.keyboard.press("Enter");
    const title = openReader(page).locator(".article h1");
    await expect(title).toHaveText("Image article");
    return title;
  }

  test("a slow 300px drag at 390 reaches Next", async ({ page }) => {
    const title = await openFirst(page);
    // 15px each 100ms: 0.15px/ms from the first touch to the lift, slower than
    // any flick, so only the distance, 77% of the width, can commit it.
    await touchFrames(
      page,
      line({ x: 340, y: 500 }, { x: 40, y: 500 }, 20).map((point) => [point]),
      () => page.clock.runFor(100),
    );
    await expect(title).toHaveText("Other article");
  });

  test("a second finger mid-swipe cancels it", async ({ page }) => {
    const title = await openFirst(page);
    const scroller = openReader(page).locator(".reader-scroll");
    const first = line({ x: 300, y: 500 }, { x: 150, y: 500 }, 6);
    const frames = first.map((point, step) =>
      step < 3 ? [point] : [point, { x: 200, y: 700 }],
    );
    await touchFrames(page, frames, async (step) => {
      if (step === 2)
        await expect(scroller).not.toHaveCSS(
          "transform",
          "matrix(1, 0, 0, 1, 0, 0)",
        );
      // Once the second finger is down the article no longer follows the
      // first.
      if (step === frames.length - 1)
        await expect(scroller).toHaveCSS(
          "transform",
          "matrix(1, 0, 0, 1, 0, 0)",
        );
    });
    // One Next from here shows the second Item; had the lift gone Next too,
    // it would show the third.
    await page.keyboard.press("j");
    await expect(title).toHaveText("Other article");
  });
});

// The article pinch-zooms: `.reader-scroll` leaves pinches to the browser as it
// leaves vertical pans (#204, R2-5).
test.describe("a pinch on the article", () => {
  test.use({ hasTouch: true });

  test("zooms it", async ({ page }) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.setViewportSize({ width: 390, height: 844 });
    await openGrid(page, "body", false, "M", {
      second: "article",
      body: "<p>An ordinary paragraph of article text.</p>".repeat(12),
    });
    await page.keyboard.press("Enter");
    await expect(openReader(page).locator(".article h1")).toHaveText(
      "Image article",
    );
    const scale = () => page.evaluate(() => visualViewport?.scale ?? 1);
    await expect.poll(scale).toBe(1);
    const upper = line({ x: 195, y: 420 }, { x: 195, y: 260 }, 10);
    const lower = line({ x: 195, y: 480 }, { x: 195, y: 640 }, 10);
    await touchFrames(
      page,
      upper.map((point, step) => [point, lower[step]]),
    );
    await expect.poll(scale).toBeGreaterThan(1.5);
  });

  // Zoomed in, a one-finger drag sideways pans the zoomed page, as a vertical
  // one scrolls it: it is never a swipe to Next or to close (#204).
  for (const [way, from, to] of [
    ["leftward", 240, 60],
    ["rightward", 60, 240],
  ] as const) {
    test(`then a ${way} drag pans it, and neither moves on nor closes`, async ({
      page,
    }) => {
      await page.emulateMedia({ reducedMotion: "reduce" });
      await page.setViewportSize({ width: 390, height: 844 });
      await openGrid(page, "body", false, "M", {
        second: "article",
        body: "<p>An ordinary paragraph of article text.</p>".repeat(12),
      });
      await page.keyboard.press("Enter");
      const title = openReader(page).locator(".article h1");
      await expect(title).toHaveText("Image article");
      const viewport = () =>
        page.evaluate(() => ({
          scale: visualViewport?.scale ?? 1,
          left: visualViewport?.offsetLeft ?? 0,
        }));
      // A small pinch about the middle leaves room to pan either way.
      const upper = line({ x: 195, y: 420 }, { x: 195, y: 380 }, 10);
      const lower = line({ x: 195, y: 480 }, { x: 195, y: 520 }, 10);
      await touchFrames(
        page,
        upper.map((point, step) => [point, lower[step]]),
      );
      await expect
        .poll(async () => (await viewport()).scale)
        .toBeGreaterThan(1.05);
      const before = await viewport();
      expect(before.left).toBeGreaterThan(5);
      await touchFrames(
        page,
        line({ x: from, y: 450 }, { x: to, y: 450 }, 10).map((point) => [
          point,
        ]),
      );
      await expect(openReader(page)).toHaveAttribute(
        "aria-label",
        "Image article",
      );
      await expect(title).toHaveText("Image article");
      await expect(openReader(page).locator(".reader-scroll")).toHaveCSS(
        "transform",
        "matrix(1, 0, 0, 1, 0, 0)",
      );
      await expect
        .poll(async () => (await viewport()).left)
        .not.toBeCloseTo(before.left, 0);
    });
  }
});
