import { openGrid } from "./grid-fixture";
import { openReader } from "./reader";
import { expect, test } from "./test";

// An article with nothing to scroll is read whole. Next resets the scroll while
// the next Item's body is still on its way, and that reset's scroll event must
// not leave a short body that arrives after it reading as unread (#201).

const long = Array.from(
  { length: 60 },
  (_, i) => `<p>Paragraph ${i} of a long article that scrolls.</p>`,
).join("");

for (const width of [390, 1280]) {
  test(`a short body reached by Next from a scrolled article reads full at ${width}px`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    const { cell } = await openGrid(page, "body", false, "M", {
      second: "article",
      body: long,
    });
    // Every fixture Item shares one body URL: the first fetch is the long
    // body, the next a short one that arrives after Next's scroll reset.
    let fetches = 0;
    await page.route("**/archive/peek.html", async (route) => {
      fetches += 1;
      if (fetches === 1) {
        await route.fulfill({ contentType: "text/html", body: long });
        return;
      }
      await new Promise((resolve) => setTimeout(resolve, 300));
      await route.fulfill({
        contentType: "text/html",
        body: "<p>A short body.</p>",
      });
    });
    // Tall enough that the short body has nothing to scroll at either width.
    await page.setViewportSize({ width, height: 1200 });
    await cell.locator(".cell-main").focus();
    await page.keyboard.press("Enter");
    const reader = openReader(page);
    const title = reader.locator(".article h1");
    await expect(title).toHaveText("Image article");
    await expect(reader.locator(".article p").nth(40)).toBeAttached();

    await reader
      .locator(".reader-scroll")
      .evaluate((scroller) => scroller.scrollTo(0, scroller.scrollHeight / 2));
    const progress = page.getByRole("progressbar", { name: "Read progress" });
    await expect
      .poll(async () => Number(await progress.getAttribute("aria-valuenow")))
      .toBeGreaterThan(0);

    await page.keyboard.press("n");
    await expect(title).toHaveText("Other article");
    await expect(reader.getByText("A short body.")).toBeVisible();
    await expect(progress).toHaveAttribute("aria-valuenow", "100");
  });
}
