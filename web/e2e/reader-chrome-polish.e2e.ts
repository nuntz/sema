import { animationsFinished } from "./animations";
import { openGrid } from "./grid-fixture";
import { openReader } from "./reader";
import { expect, type Page, test } from "./test";

// Three small details of the reader's chrome, through the App (#209, from the
// reader review, pass two: R2-12, R2-21, R2-22).

/** A white photo, as bright as a Lead Image gets. */
const brightImage =
  '<svg xmlns="http://www.w3.org/2000/svg" width="1600" height="1000"><rect width="1600" height="1000" fill="#fff"/></svg>';

/** Opens the reader on the fixture's Item, from its focused cell. */
async function openOnItem(page: Page, options: Parameters<typeof openGrid>[4]) {
  await openGrid(page, "image", false, "M", options);
  await page.keyboard.press("Enter");
  const reader = openReader(page);
  await expect(reader).toBeVisible();
  await animationsFinished(reader);
  return reader;
}

// The expand pill is media chrome over a photo, so its glyph is the pill's own
// light ink in both themes (the Dark Frame Rule), not the page's tertiary ink,
// which over a bright photo in light read at 1.14:1 (R2-12, #116's R16).
test("in light, the image expand pill's glyph is the pill's light ink over a bright Lead Image and body image", async ({
  page,
}) => {
  await page.emulateMedia({ colorScheme: "light" });
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.route("**/media/e2e/bright/*.svg", (route) =>
    route.fulfill({ contentType: "image/svg+xml", body: brightImage }),
  );
  const reader = await openOnItem(page, {
    lead: { media_url: "/media/e2e/bright/lead.svg" },
    body: '<p>Article body</p><img src="/media/e2e/bright/body.svg" width="1600" height="1000" alt="Bright">',
  });
  const article = reader.locator(".article");
  for (const wrapper of [
    article.locator(".lb-lead-host.lb-inline"),
    article.locator(".article-body .lb-inline"),
  ]) {
    await wrapper.scrollIntoViewIfNeeded();
    await wrapper.hover();
    const pill = wrapper.locator(".lb-hover-pill");
    await expect(pill).toHaveCSS("opacity", "1");
    await expect(pill).toHaveCSS("color", "rgb(244, 242, 238)");
    await expect(pill.locator(".icon")).toHaveCSS(
      "color",
      "rgb(244, 242, 238)",
    );
  }
});

// Send names its key in a tooltip, as Keep, copy link, similar and original
// do, whether or not the header shows its label (R2-21).
for (const scrolled of [false, true]) {
  test(`the reader's Send names its key in a tooltip on the ${scrolled ? "scrolled" : "unscrolled"} header at 1280px`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    const reader = await openOnItem(page, {
      sendLabel: "Send to the reading list",
      body: Array.from(
        { length: 40 },
        (_, index) => `<p>Paragraph ${index + 1} of the article.</p>`,
      ).join(""),
    });
    const header = page.locator(".app-header--reader");
    if (scrolled) {
      await reader.locator(".reader-scroll").evaluate((element) => {
        element.scrollTop = 181;
      });
      await expect(header).toHaveAttribute("data-scrolled", "");
    } else await expect(header).not.toHaveAttribute("data-scrolled");
    const send = header.getByRole("button", {
      name: "Send to the reading list",
      exact: true,
    });
    await send.hover();
    const tooltip = send.locator(".tooltip-bubble");
    // The tooltip shows after a 450ms delay, which SEMA_E2E_STRESS=animation
    // plays at a tenth of its speed: 4.5s of the default 5s.
    await expect(tooltip).toBeVisible({ timeout: 10_000 });
    await expect(tooltip).toHaveText("Send to the reading lists");
    await expect(tooltip.locator("kbd")).toHaveText("s");
  });
}

// A tap on the More sheet's scrim closes the sheet and flashes nothing: the
// global reset covers only buttons and links, and the scrim is a click target
// (R2-22).
test("the reader's More sheet scrim has no tap highlight", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const reader = await openOnItem(page, {});
  await reader
    .locator(".reader-bottom-actions")
    .getByRole("button", { name: "More actions" })
    .click();
  const layer = page.locator(".reader-action-sheet-layer");
  await expect(layer.locator(".reader-action-sheet")).toBeVisible();
  await expect(layer).toHaveCSS(
    "-webkit-tap-highlight-color",
    "rgba(0, 0, 0, 0)",
  );
});
