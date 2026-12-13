import { animationsFinished } from "./animations";
import { openReader } from "./reader";
import { expect, type Page, test } from "./test";

// The reader's last visual details follow DESIGN.md (#122), through the reader
// fixture (`web/src/e2e/header-fixture.tsx`), which passes the props App
// passes. None of these depend on App state.

async function openFixtureReader(page: Page, params = "") {
  // The fixture's Lead Image is served here: one that fails to load
  // collapses, pill and all (#207).
  await page.route("**/media/e2e/reader-media/*.svg", (route) =>
    route.fulfill({
      contentType: "image/svg+xml",
      body: '<svg xmlns="http://www.w3.org/2000/svg" width="640" height="360"><rect width="640" height="360" fill="#52697c"/></svg>',
    }),
  );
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

// A quote's rule spans its text, ending as far below the last line as it
// starts above the first, and a table leaves the body's paragraph spacing
// below it (#122, R21).
for (const width of [390, 1280]) {
  test(`a quote's rule ends with its last line, and a table keeps the paragraph spacing, at ${width}px`, async ({
    page,
  }) => {
    await page.route("**/e2e/reader-body.html", (route) =>
      route.fulfill({
        contentType: "text/html",
        body: [
          "<p>First paragraph.</p>",
          "<p>Second paragraph.</p>",
          "<blockquote><p>The quote opens here.</p><p>The quote ends here.</p></blockquote>",
          "<table><tr><th>Head</th><td>Cell</td></tr></table>",
          "<p>After the table.</p>",
        ].join(""),
      }),
    );
    await page.setViewportSize({ width, height: 800 });
    await openFixtureReader(page);
    const body = openReader(page).locator(".article-body");
    await expect(body.locator("p").last()).toHaveText("After the table.");
    await expect
      .poll(() =>
        body.evaluate((root) => {
          const box = (element: Element | null) => {
            if (!element) throw new Error("missing an element");
            const rect = element.getBoundingClientRect();
            if (rect.height === 0) throw new Error("an element has no height");
            return rect;
          };
          // Line boxes, not glyph boxes: a glyph box sits off-centre in its
          // line by the font's ascent and descent.
          const quote = root.querySelector("blockquote");
          const above =
            box(quote?.querySelector("p:first-child") ?? null).top -
            box(quote).top;
          const below =
            box(quote).bottom -
            box(quote?.querySelector("p:last-child") ?? null).bottom;
          const paragraphs = root.querySelectorAll(":scope > p");
          const spacing = box(paragraphs[1]).top - box(paragraphs[0]).bottom;
          const belowTable =
            box(paragraphs[2]).top - box(root.querySelector("table")).bottom;
          const errors: string[] = [];
          if (spacing <= 0) errors.push(`paragraph spacing ${spacing}`);
          if (Math.abs(below - above) > 1)
            errors.push(
              `rule ${above}px above the first line, ${below}px below the last`,
            );
          if (Math.abs(belowTable - spacing) > 0.5)
            errors.push(
              `${belowTable}px below the table, ${spacing}px between paragraphs`,
            );
          return errors;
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

// The title, byline and summary take their own direction, and an Arabic name
// in the byline doesn't pull the date into its run: in en-GB the day after an
// Arabic name would otherwise read as part of it, before the month (#122, R19).
test.describe("right-to-left text", () => {
  test.use({ locale: "en-GB" });

  /** The direction each element takes, and whether its first character sits
   * at the edge it starts from. */
  const directions = (page: Page) =>
    openReader(page)
      .locator(".article")
      .evaluate((article) =>
        [".article h1", ".article-summary > p", ".byline"].map((selector) => {
          const element = article.querySelector(selector);
          if (!element) throw new Error(`no ${selector}`);
          const walker = document.createTreeWalker(
            element,
            NodeFilter.SHOW_TEXT,
            (node) =>
              node.textContent?.trim()
                ? NodeFilter.FILTER_ACCEPT
                : NodeFilter.FILTER_SKIP,
          );
          const text = walker.nextNode();
          if (!(text instanceof Text))
            throw new Error(`no text in ${selector}`);
          const range = document.createRange();
          range.setStart(text, 0);
          range.setEnd(text, 1);
          const glyph = range.getBoundingClientRect();
          const box = element.getBoundingClientRect();
          const direction = getComputedStyle(element).direction;
          const atStart =
            direction === "rtl"
              ? Math.abs(box.right - glyph.right) < 1
              : Math.abs(glyph.left - box.left) < 1;
          return `${selector}: ${direction}${atStart ? "" : ", off its start edge"}`;
        }),
      );

  test("Arabic titles and summaries run right to left, English ones left to right", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await openFixtureReader(page, "rtl=author");
    await expect
      .poll(() => directions(page))
      .toEqual([
        ".article h1: rtl",
        ".article-summary > p: rtl",
        // "By" and the date are in the reader's language.
        ".byline: ltr",
      ]);

    await openFixtureReader(page);
    await expect
      .poll(() => directions(page))
      .toEqual([
        ".article h1: ltr",
        ".article-summary > p: ltr",
        ".byline: ltr",
      ]);
  });

  for (const [who, params] of [
    ["an Arabic author", "rtl=author"],
    ["an Arabic feed name", "rtl=feed"],
  ] as const) {
    test(`the byline's date reads in order after ${who}`, async ({ page }) => {
      await page.setViewportSize({ width: 390, height: 780 });
      await openFixtureReader(page, params);
      const byline = openReader(page).locator(".byline");
      await expect(byline).toContainText(" · ");
      await expect
        .poll(() =>
          byline.evaluate((element) => {
            // Every character of the byline with its box, in reading order.
            const characters: { character: string; left: number }[] = [];
            const walker = document.createTreeWalker(
              element,
              NodeFilter.SHOW_TEXT,
            );
            for (let node = walker.nextNode(); node; node = walker.nextNode())
              if (node instanceof Text)
                for (let offset = 0; offset < node.length; offset++) {
                  const range = document.createRange();
                  range.setStart(node, offset);
                  range.setEnd(node, offset + 1);
                  characters.push({
                    character: node.data[offset],
                    left: range.getBoundingClientRect().left,
                  });
                }
            const separator = characters.findIndex(
              ({ character }) => character === "·",
            );
            if (separator < 0) return ["no separator"];
            const name = characters
              .slice(0, separator)
              .filter(({ character }) => /[؀-ۿ]/.test(character));
            const date = characters
              .slice(separator + 1)
              .filter(({ character }) => character.trim());
            const errors: string[] = [];
            if (name.length === 0 || date.length === 0)
              errors.push("no name or no date");
            const nameRight = Math.max(...name.map(({ left }) => left));
            for (const [index, { character, left }] of date.entries()) {
              if (left <= nameRight)
                errors.push(`${character} sits left of the name`);
              const previous = date[index - 1];
              if (previous && left <= previous.left)
                errors.push(`${character} sits left of ${previous.character}`);
            }
            return errors;
          }),
        )
        .toEqual([]);
    });
  }
});
