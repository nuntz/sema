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
