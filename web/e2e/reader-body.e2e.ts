import { openGrid } from "./grid-fixture";
import { openReader } from "./reader";
import { expect, test } from "./test";

// Where the reader's body comes from is App's (`api.body`), so a body that
// fails to load runs through the App (#88, #90): Try again fetches it again in
// the browser, and asks the server for nothing (#121, R4).

test("a body that didn't load says so, and Try again fetches it again", async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  const { mutations } = await openGrid(page, "body");
  let attempts = 0;
  await page.route("**/archive/peek.html", (route) =>
    attempts++ === 0
      ? route.fulfill({ status: 503, body: "unavailable" })
      : route.fulfill({
          contentType: "text/html",
          body: "<p>The article, second time lucky.</p>",
        }),
  );
  await page.keyboard.press("Enter");
  const article = openReader(page).locator(".article");
  const note = article.locator(".original-required");
  await expect(note.locator("p")).toHaveText("The article didn't load.");
  await expect(
    note.getByRole("link", { name: "Open original", exact: true }),
  ).toBeVisible();

  await note.getByRole("button", { name: "Try again" }).click();
  await expect(article.locator(".article-body")).toHaveText(
    "The article, second time lucky.",
  );
  await expect(note).toHaveCount(0);
  expect(attempts).toBe(2);
  expect(mutations.filter((path) => path.endsWith("/retry"))).toEqual([]);
});
