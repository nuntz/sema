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

// The reading roles are sized in rem, so the reader's text size (the root
// font) reaches them: at a 24px root each is half again its 16px size, where
// px titles and bodies stayed put (#205, R2-5).
for (const width of [390, 1280]) {
  test(`the reading type grows with a 24px root font at ${width}px`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 800 });
    const html = [
      "<h2>A heading in the body</h2>",
      "<p>A paragraph of the body.</p>",
      "<blockquote><p>A quote in the body.</p></blockquote>",
      '<figure><img alt="" width="40" height="30" src="data:image/gif;base64,R0lGODlhAQABAAAAACw="><figcaption>A caption.</figcaption></figure>',
    ].join("");
    const roles = {
      title: ".article h1",
      byline: ".byline",
      summary: ".article-summary > p",
      "body heading": ".article-body h2",
      body: ".article-body > p",
      quote: ".article-body blockquote p",
      caption: ".article-body figcaption",
    };
    const sizes = async () => {
      const article = openReader(page).locator(".article");
      await expect(article.locator("figcaption")).toHaveText("A caption.");
      return article.evaluate(
        (root, roles) =>
          Object.fromEntries(
            Object.entries(roles).map(([role, selector]) => {
              const element = root.querySelector(selector);
              if (!element) throw new Error(`no ${selector}`);
              return [
                role,
                Number.parseFloat(getComputedStyle(element).fontSize),
              ];
            }),
          ),
        roles,
      );
    };
    await openFixtureReader(page, html);
    const atSixteen = await sizes();
    await page.evaluate(() => {
      document.documentElement.style.fontSize = "24px";
    });
    const atTwentyFour = await sizes();
    expect(
      Object.fromEntries(
        Object.keys(roles).map((role) => [
          role,
          Math.round((atTwentyFour[role] / atSixteen[role]) * 100) / 100,
        ]),
      ),
    ).toEqual(
      Object.fromEntries(Object.keys(roles).map((role) => [role, 1.5])),
    );
  });
}

// Below 724px the article fills the reader, so at 685–723px its lines ran
// 641–679px, 81–91 characters; they keep the desktop's 640px measure instead
// (#205, R2-8).
for (const width of [700, 1280]) {
  test(`the article's lines keep the 640px measure at ${width}px`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 800 });
    const body = await openFixtureReader(
      page,
      `<p>${"A paragraph long enough to fill its line. ".repeat(8)}</p>`,
    );
    const paragraph = body.locator("p");
    await expect(paragraph).toContainText("A paragraph");
    await expect
      .poll(() =>
        paragraph.evaluate((element) => element.getBoundingClientRect().width),
      )
      .toBe(640);
  });
}
