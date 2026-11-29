import { animationsFinished } from "./animations";
import { openReader } from "./reader";
import { expect, type Page, test } from "./test";

// The reader's last visual details follow DESIGN.md (#122), through the reader
// fixture (`web/src/e2e/header-fixture.tsx`), which passes the props App
// passes. None of these depend on App state.

async function openFixtureReader(page: Page, params = "") {
  await page.goto(`/e2e/header-fixture.html?view=reader&${params}`);
  await page.locator(".app-header").waitFor();
  await animationsFinished(page.locator(".reader"));
}

// The expand pill sits over a photo, so it is media chrome and stays dark in
// both themes (the Dark Frame Rule): `media-pill-bg` under `media-fg-primary`
// (#122, R16).
for (const theme of ["dark", "light"] as const) {
  test(`the image expand pill stays dark over the Lead Image and body images in ${theme}`, async ({
    page,
  }) => {
    await page.emulateMedia({ colorScheme: theme });
    await page.setViewportSize({ width: 1280, height: 800 });
    await openFixtureReader(page, "media=image");
    const article = openReader(page).locator(".article");
    for (const wrapper of [
      article.locator(".lb-lead-host.lb-inline"),
      article.locator(".article-body .lb-inline").first(),
    ]) {
      await wrapper.scrollIntoViewIfNeeded();
      await wrapper.hover();
      const pill = wrapper.locator(".lb-hover-pill");
      await expect(pill).toHaveCSS("opacity", "1");
      await expect(pill).toHaveCSS(
        "background-color",
        "rgba(23, 24, 26, 0.72)",
      );
      await expect(pill).toHaveCSS("color", "rgb(244, 242, 238)");
    }
  });
}

// Body emphasis renders visibly heavier than the Reading weight (300 on dark,
// 400 on paper), where `bolder` gave 400 on 300 and a table header's 700 left
// the Three Faces Rule's 300–600 (#122, R17).
for (const theme of ["dark", "light"] as const) {
  test(`body emphasis and table headers are heavier than the body, inside 300–600, in ${theme}`, async ({
    page,
  }) => {
    await page.emulateMedia({ colorScheme: theme });
    await page.route("**/e2e/reader-body.html", (route) =>
      route.fulfill({
        contentType: "text/html",
        body: "<p>Plain, <strong>strong</strong> and <b>bold</b>.</p><table><tr><th>Head</th><td>Cell</td></tr></table>",
      }),
    );
    await page.setViewportSize({ width: 1280, height: 800 });
    await openFixtureReader(page);
    const body = openReader(page).locator(".article-body");
    await expect(body.locator("th")).toHaveText("Head");
    await expect
      .poll(() =>
        body.evaluate((root) => {
          const weight = (selector: string) => {
            const element = root.querySelector(selector);
            if (!element) throw new Error(`no ${selector}`);
            return Number(getComputedStyle(element).fontWeight);
          };
          const plain = weight("p");
          return ["strong", "b", "th"].flatMap((selector) => {
            const heavy = weight(selector);
            return heavy - plain >= 200 && heavy <= 600
              ? []
              : [`${selector} ${heavy} on a ${plain} body`];
          });
        }),
      )
      .toEqual([]);
  });
}

// A tap on an image that opens the lightbox flashes nothing: the global reset
// covers only `button` and `a`, so the wrappers clear it themselves (#122, R23).
test("image wrappers that open the lightbox have no tap highlight", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 780 });
  await openFixtureReader(page, "media=image");
  const article = openReader(page).locator(".article");
  await expect(article.locator(".article-body .lb-inline")).toHaveCount(3);
  const clear = "rgba(0, 0, 0, 0)";
  await expect
    .poll(() =>
      article.evaluate((root) =>
        [...root.querySelectorAll(".lb-inline, .lb-openable")].map(
          (element) =>
            `${element.className}: ${getComputedStyle(element).getPropertyValue("-webkit-tap-highlight-color")}`,
        ),
      ),
    )
    .toEqual([
      `lb-lead-host lb-inline: ${clear}`,
      `article-lead lb-openable: ${clear}`,
      ...Array.from({ length: 3 }, () => [
        `lb-inline: ${clear}`,
        `lb-openable: ${clear}`,
      ]).flat(),
    ]);
});
