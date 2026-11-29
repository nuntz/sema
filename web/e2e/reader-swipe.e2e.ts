import { openGrid } from "./grid-fixture";
import { openReader, touchReader as touch } from "./reader";
import { expect, type Page, test } from "./test";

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
