import { animationsFinished } from "./animations";
import { textContrast } from "./contrast";
import { openReader } from "./reader";
import { expect, type Page, test } from "./test";

// The article column reads comfortably (#205): links pass on paper, the
// reading type follows the root font, the measure holds below 724px, each
// paragraph runs in its own direction, and deep quotes don't crush the column.
// Through the reader fixture (`web/src/e2e/header-fixture.tsx`), since none of
// it depends on App state.

async function openFixtureReader(page: Page, body: string, params = "") {
  await page.route("**/e2e/reader-body.html", (route) =>
    route.fulfill({ contentType: "text/html", body }),
  );
  await page.goto(`/e2e/header-fixture.html?view=reader&${params}`);
  await page.locator(".app-header").waitFor();
  await animationsFinished(page.locator(".reader"));
  return openReader(page).locator(".article-body");
}

// Deep Marker is the accent wherever it is text on Proof Paper; at #5f7a0c
// body links were 4.12:1 (#205, R2-4).
for (const theme of ["dark", "light"] as const) {
  test(`body links read at 4.5:1 in ${theme}`, async ({ page }) => {
    await page.emulateMedia({ colorScheme: theme });
    await page.setViewportSize({ width: 1280, height: 800 });
    const body = await openFixtureReader(
      page,
      '<p>Read <a href="https://example.com/">the whole story</a> here.</p>',
    );
    const link = body.getByRole("link", { name: "the whole story" });
    await expect(link).toBeVisible();
    expect(await textContrast(link)).toBeGreaterThanOrEqual(4.5);
  });
}
