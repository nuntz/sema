import { animationsFinished } from "./animations";
import { openReader } from "./reader";
import { expect, type Page, test } from "./test";

// What the reader says and how it colours it, through the reader fixture
// (`web/src/e2e/header-fixture.tsx`), which passes the props App passes.
// Which body loads, and what Next and Keep change, are App's: their specs run
// through the App (reader-next.e2e.ts, reader-body.e2e.ts).

async function openFixtureReader(page: Page, params = "") {
  await page.goto(`/e2e/header-fixture.html?view=reader&${params}`);
  await page.locator(".app-header").waitFor();
  await animationsFinished(page.locator(".reader"));
}

test("the phone toolbar's Keep is named Keep and says whether it is pressed", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 780 });
  await openFixtureReader(page);
  const toolbar = openReader(page).locator(".reader-bottom-actions");
  const keep = toolbar.getByRole("button", { name: "Keep", exact: true });
  await expect(keep).toHaveAttribute("aria-pressed", "false");
  await keep.click();
  await expect(keep).toHaveAttribute("aria-pressed", "true");
  // The glossary avoids "archive" for Keep and "remove" for Unkeep.
  await expect(toolbar.getByRole("button", { name: /archive/i })).toHaveCount(
    0,
  );
});
