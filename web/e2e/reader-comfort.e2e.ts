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

// Ingest strips `dir`, so each body block takes its direction from its own
// first strong character, and a mixed Arabic paragraph runs right to left
// from the right edge while an English one stays on the left (#205, R2-9).
test("each body block runs in its own direction at 390px", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 780 });
  const arabic = "هذه فقرة عربية فيها كلمات English words في وسطها.";
  const english = "An English paragraph with عربي in the middle.";
  const body = await openFixtureReader(
    page,
    [
      `<h2>${arabic}</h2>`,
      `<p>${arabic}</p>`,
      `<p>${english}</p>`,
      `<ul><li>${arabic}</li></ul>`,
      `<blockquote><p>${arabic}</p></blockquote>`,
      `<table><tr><th>${arabic}</th><td>${english}</td></tr><tr><th>${english}</th><td>${arabic}</td></tr></table>`,
    ].join(""),
  );
  await expect(body.locator("td").last()).toContainText("هذه");
  await expect
    .poll(() =>
      body.evaluate((root) =>
        [
          ...root.querySelectorAll(
            ":scope > h2, :scope > p, li, blockquote p, th, td",
          ),
        ].map((element) => {
          const text = [...element.childNodes].find(
            (node): node is Text => node instanceof Text,
          );
          if (!text) throw new Error(`no text in ${element.tagName}`);
          const range = document.createRange();
          range.setStart(text, 0);
          range.setEnd(text, 1);
          const glyph = range.getBoundingClientRect();
          const box = element.getBoundingClientRect();
          const style = getComputedStyle(element);
          const left = box.left + Number.parseFloat(style.paddingLeft);
          const right = box.right - Number.parseFloat(style.paddingRight);
          const edge =
            Math.abs(glyph.right - right) < 2
              ? "right"
              : Math.abs(glyph.left - left) < 2
                ? "left"
                : `${glyph.left - left}px in`;
          const language = /[؀-ۿ]/.test(text.data[0]) ? "Arabic" : "English";
          return `${element.tagName.toLowerCase()} ${language}: starts ${edge}`;
        }),
      ),
    )
    .toEqual([
      "h2 Arabic: starts right",
      "p Arabic: starts right",
      "p English: starts left",
      "li Arabic: starts right",
      "p Arabic: starts right",
      "th Arabic: starts right",
      "td English: starts left",
      "th English: starts left",
      "td Arabic: starts right",
    ]);
});

// Each quote indents its text from the one around it, but only for three
// levels: ten nested quotes left a 36px column at 320px. Every level keeps its
// 2px rule; past three, the rule sits between the third's rule and the text,
// where the text no longer moves (#205).
test("a quote's indent stops growing after three levels at 320px, and every level keeps its rule", async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 780 });
  const nested = Array.from(
    { length: 10 },
    (_, index) => index + 1,
  ).reduceRight(
    (inner, level) => `<blockquote><p>Level ${level}.</p>${inner}</blockquote>`,
    "",
  );
  const body = await openFixtureReader(page, `<p>Before.</p>${nested}`);
  await expect(body.getByText("Level 10.")).toBeVisible();
  await expect
    .poll(() =>
      body.evaluate((root) => {
        const left = (element: Element | null) => {
          if (!element) throw new Error("missing an element");
          return element.getBoundingClientRect().left;
        };
        const start = left(root.querySelector(":scope > p"));
        return [...root.querySelectorAll("blockquote")].map((quote) => {
          const style = getComputedStyle(quote);
          const text = quote.querySelector(":scope > p");
          return `${text?.textContent} ${Math.round(left(text) - start)}px in, a ${style.borderLeftWidth} ${style.borderLeftStyle} rule ${Math.round(left(quote) - start)}px in`;
        });
      }),
    )
    .toEqual([
      "Level 1. 24px in, a 2px solid rule 0px in",
      "Level 2. 48px in, a 2px solid rule 24px in",
      "Level 3. 72px in, a 2px solid rule 48px in",
      ...Array.from(
        { length: 7 },
        (_, index) => `Level ${index + 4}. 72px in, a 2px solid rule 60px in`,
      ),
    ]);
});
