import { animationsFinished } from "./animations";
import { openGrid } from "./grid-fixture";
import { openReader } from "./reader";
import { expect, type Page, test } from "./test";

// A Story Member's reader names the Story's other Sources under the byline
// (#123). Its rendering goes through the reader fixture
// (`web/src/e2e/header-fixture.tsx`), which passes the Sources the way App
// does; which Story an Item belongs to, which grid shows the line, and what
// opening a Source does are App's, so those run through `openGrid`.

async function openFixtureReader(page: Page, params = "") {
  await page.goto(`/e2e/header-fixture.html?view=reader&${params}`);
  await page.locator(".app-header").waitFor();
  await animationsFinished(page.locator(".reader"));
}

for (const width of [320, 1280]) {
  test(`a Story Member's reader names the other Sources under the byline, in mono, at ${width}px`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 800 });
    await openFixtureReader(page, "story=2");
    const article = openReader(page).locator(".article");
    const line = article.locator(".reader-sources");
    await expect(line).toHaveText(
      "Also covered by The Wire Service · Morning Ledger",
    );
    await expect
      .poll(() =>
        line.evaluate((element) => {
          const byline = element.previousElementSibling;
          const article = element.closest(".article");
          if (!byline || !article) return "missing byline or article";
          const box = element.getBoundingClientRect();
          const bylineBox = byline.getBoundingClientRect();
          const articleBox = article.getBoundingClientRect();
          return {
            afterByline: byline.matches(".byline"),
            below: box.top >= bylineBox.bottom,
            gap: box.top - bylineBox.bottom < 12,
            inside:
              box.left >= articleBox.left - 0.5 &&
              box.right <= articleBox.right + 0.5 &&
              element.scrollWidth <= element.clientWidth,
            mono: [element, ...element.querySelectorAll("button")].every(
              (part) =>
                getComputedStyle(part).fontFamily.includes("IBM Plex Mono"),
            ),
          };
        }),
      )
      .toEqual({
        afterByline: true,
        below: true,
        gap: true,
        inside: true,
        mono: true,
      });

    await line.getByRole("button", { name: "Morning Ledger" }).click();
    await expect(page.locator("body")).toHaveAttribute(
      "data-opened-member",
      "member-2",
    );
  });
}

test("past three Sources the line names three and how many more, and names them all on request", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 800 });
  await openFixtureReader(page, "story=5");
  const line = openReader(page).locator(".reader-sources");
  await expect(line).toHaveText(
    "Also covered by The Wire Service · Morning Ledger · Coastal Gazette · +2 more",
  );
  await line.getByRole("button", { name: "+2 more" }).click();
  await expect(line).toHaveText(
    "Also covered by The Wire Service · Morning Ledger · Coastal Gazette · Harbour Notes · Evening Post",
  );
  // The control that was pressed is gone, so focus lands on the first Source
  // it revealed rather than falling to the page.
  await expect(
    line.getByRole("button", { name: "Harbour Notes" }),
  ).toBeFocused();
});

test("the Lead's reader names the Headline's Source, which opens the Headline's reader, and Next and Previous walk the grid from there", async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.setViewportSize({ width: 1280, height: 800 });
  // An M Story lists no Headline in grid order, so its Headline sits where
  // its Story does: after the Lead, before the article that follows.
  const { cell } = await openGrid(page, "image", false, "M", {
    story: true,
    second: "article",
  });
  await page.keyboard.press("Enter");
  const reader = openReader(page);
  const title = reader.locator(".article h1");
  await expect(title).toHaveText("Image article");
  const line = reader.locator(".reader-sources");
  await expect(line).toHaveText("Also covered by Wire");

  await line.getByRole("button", { name: "Wire", exact: true }).click();
  await expect(title).toHaveText("Another headline");
  await expect(line).toHaveText("Also covered by Daily");
  const visible = (name: string) =>
    reader.getByRole("button", { name, exact: true }).filter({ visible: true });
  await visible("Previous item").click();
  await expect(title).toHaveText("Image article");

  await line.getByRole("button", { name: "Wire", exact: true }).click();
  await expect(title).toHaveText("Another headline");
  await visible("Next item").click();
  await expect(title).toHaveText("Other article");
  await expect(line).toHaveCount(0);

  // Closing from a Headline the grid doesn't list puts focus on its Story.
  await visible("Previous item").click();
  await expect(title).toHaveText("Image article");
  await line.getByRole("button", { name: "Wire", exact: true }).click();
  await expect(title).toHaveText("Another headline");
  await page.keyboard.press("Escape");
  await expect(cell.locator(".cell-main, .story-lead").first()).toBeFocused();
});

test("from a Headline's reader, opening the Lead's Source opens the Story and marks every Member Read", async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.setViewportSize({ width: 1280, height: 800 });
  const { cell, mutations } = await openGrid(page, "image", false, "L", {
    story: true,
  });
  await cell.locator(".story-headline").focus();
  await page.keyboard.press("Enter");
  const reader = openReader(page);
  const title = reader.locator(".article h1");
  await expect(title).toHaveText("Another headline");
  // Opening a Headline marks only that Member Read, as on the grid.
  await expect
    .poll(() => mutations.filter((path) => path.includes("read")))
    .toEqual(["/api/items/headline/read"]);

  await reader
    .locator(".reader-sources")
    .getByRole("button", { name: "Daily", exact: true })
    .click();
  await expect(title).toHaveText("Image article");
  await expect
    .poll(() => mutations.filter((path) => path.includes("read")))
    .toEqual(["/api/items/headline/read", "/api/items/read-batch"]);
});

test("in Chrono order a Story's Member names no other Sources", async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.setViewportSize({ width: 1280, height: 800 });
  await openGrid(page, "image", false, "M", { story: true, order: "chrono" });
  await page.keyboard.press("Enter");
  const article = openReader(page).locator(".article");
  await expect(article.locator("h1")).toHaveText("Image article");
  await expect(article.locator(".byline")).toBeVisible();
  await expect(article.locator(".reader-sources")).toHaveCount(0);
});

test("an Item outside a Story names no other Sources", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await openFixtureReader(page);
  const article = openReader(page).locator(".article");
  await expect(article.locator(".byline")).toBeVisible();
  await expect(article.locator(".reader-sources")).toHaveCount(0);
});
