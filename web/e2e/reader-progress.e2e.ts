import { openGrid } from "./grid-fixture";
import { resizeGrid } from "./grid-resize";
import { openReader } from "./reader";
import { expect, type Page, test } from "./test";

// The read-progress fill follows what the article holds, not only its scroll
// events: a body with nothing to scroll is read whole, but not one still on its
// way or one that failed, and a body that grows after it lands, as an image
// without a stored size loads, is measured again (#201).

const long = Array.from(
  { length: 60 },
  (_, i) => `<p>Paragraph ${i} of a long article that scrolls.</p>`,
).join("");

/** A tall image that arrives late and carries no stored size, so the body
 * grows once it loads. */
const lateImage = (page: Page) =>
  page.route("**/media/e2e/late.svg", async (route) => {
    await new Promise((resolve) => setTimeout(resolve, 400));
    await route.fulfill({
      contentType: "image/svg+xml",
      body: '<svg xmlns="http://www.w3.org/2000/svg" width="800" height="12000"><rect width="800" height="12000" fill="#888"/></svg>',
    });
  });

/** Opens the first fixture Item by key at `width`, tall enough that a short
 * body has nothing to scroll, with each body fetch answered by `answer`. */
async function openAt(
  page: Page,
  width: number,
  answer: (fetch: number) => { status?: number; body: string },
) {
  // openGrid turns Unread off with the desktop header's switch.
  await page.setViewportSize({ width: 1280, height: 800 });
  const { cell } = await openGrid(page, "body", false, "M", {
    second: "article",
    body: long,
  });
  // Every fixture Item shares one body URL; the test answers each fetch, and
  // a later one arrives after Next's scroll reset.
  let fetches = 0;
  await page.route("**/archive/peek.html", async (route) => {
    fetches += 1;
    const { status, body } = answer(fetches);
    if (fetches > 1) await new Promise((resolve) => setTimeout(resolve, 300));
    await route.fulfill({
      status: status ?? 200,
      contentType: "text/html",
      body,
    });
  });
  await resizeGrid(page, width, 1200);
  await cell.locator(".cell-main").focus();
  await page.keyboard.press("Enter");
  const reader = openReader(page);
  await expect(reader.locator(".article h1")).toHaveText("Image article");
  return reader;
}

const progressNow = (page: Page) =>
  page
    .getByRole("progressbar", { name: "Read progress" })
    .getAttribute("aria-valuenow")
    .then(Number);

for (const width of [390, 1280]) {
  test(`a short body reached by Next from a scrolled article reads full at ${width}px`, async ({
    page,
  }) => {
    const reader = await openAt(page, width, (fetch) => ({
      body: fetch === 1 ? long : "<p>A short body.</p>",
    }));
    await expect(reader.locator(".article p").nth(40)).toBeAttached();
    await reader
      .locator(".reader-scroll")
      .evaluate((scroller) => scroller.scrollTo(0, scroller.scrollHeight / 2));
    await expect.poll(() => progressNow(page)).toBeGreaterThan(0);

    await page.keyboard.press("n");
    await expect(reader.locator(".article h1")).toHaveText("Other article");
    await expect(reader.getByText("A short body.")).toBeVisible();
    await expect.poll(() => progressNow(page)).toBe(100);
  });

  test(`a body that grows as its image loads is measured again at ${width}px`, async ({
    page,
  }) => {
    await lateImage(page);
    const reader = await openAt(page, width, (fetch) => ({
      body:
        fetch === 1
          ? long
          : '<p>A short body.</p><img src="/media/e2e/late.svg" alt="Late">',
    }));
    await page.keyboard.press("n");
    await expect(reader.locator(".article h1")).toHaveText("Other article");
    await expect(reader.getByText("A short body.")).toBeVisible();
    // The image has landed and the article now scrolls, unread.
    await expect
      .poll(() =>
        reader
          .locator(".reader-scroll")
          .evaluate(
            (scroller) => scroller.scrollHeight > scroller.clientHeight * 2,
          ),
      )
      .toBe(true);
    await expect.poll(() => progressNow(page)).toBe(0);
  });

  test(`a body that didn't load reads empty, through Try again, at ${width}px`, async ({
    page,
  }) => {
    const reader = await openAt(page, width, (fetch) =>
      fetch === 1 ? { status: 500, body: "" } : { body: long },
    );
    await expect(reader.getByText("The article didn't load.")).toBeVisible();
    await expect(
      reader.getByRole("button", { name: "Try again" }),
    ).toBeVisible();
    // The failure note is laid out by now; the fill never filled for it.
    await expect.poll(() => progressNow(page)).toBe(0);

    await reader.getByRole("button", { name: "Try again" }).click();
    await expect(reader.locator(".article p").nth(40)).toBeAttached();
    await expect.poll(() => progressNow(page)).toBe(0);
  });

  test(`an Item with no body reads empty beside its note at ${width}px`, async ({
    page,
  }) => {
    // A blank stored body is an extraction that found no text.
    const reader = await openAt(page, width, () => ({ body: "   " }));
    await expect(
      reader.getByText("Sema couldn't extract this page's text."),
    ).toBeVisible();
    // The note is laid out by now; the fill never filled for it.
    await expect.poll(() => progressNow(page)).toBe(0);
  });
}
