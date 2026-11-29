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

test("the reading time counts the article's words, not its markup", async ({
  page,
}) => {
  // 660 words, each wrapped in markup six times its length: 3 minutes at 220
  // words a minute, where counting the markup would say 21.
  const words = Array.from(
    { length: 660 },
    () => '<span class="w a b c d e">word</span>',
  ).join(" ");
  await page.route("**/e2e/reader-body.html", (route) =>
    route.fulfill({ contentType: "text/html", body: `<p>${words}</p>` }),
  );
  await page.setViewportSize({ width: 1280, height: 800 });
  await openFixtureReader(page);
  const reader = openReader(page);
  await expect(reader.locator(".article-body")).toContainText("word word");
  await expect(reader.locator(".article-kicker")).toHaveText(
    "ARTICLE · 3 MIN READ",
  );
});

test("the reading time hides when there is no body", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await openFixtureReader(page, "body=none");
  const reader = openReader(page);
  await expect(reader.locator(".article-summary")).toBeVisible();
  await expect(reader.locator(".article-kicker")).toHaveText("ARTICLE");
});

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
