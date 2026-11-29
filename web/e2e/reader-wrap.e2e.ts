import { openReader } from "./reader";
import { expect, test } from "./test";

// Long words and URLs wrap inside the article measure, so no text runs off
// where a phone can't reach it (#117, R5). The fixture's `long=1` gives the
// title, summary and byline one unbroken word each; the body carries URLs.
const url =
  "https://example.com/2026/08/25/undersea-cable-repairs-are-taking-three-times-longer-than-a-decade-ago?utm_source=feed&utm_medium=rss";
const body = `<p>Read more at ${url} before it moves.</p><p><a href="${url}">${url}</a></p>`;

for (const width of [320, 390, 1280]) {
  test(`long words and URLs wrap inside the article at ${width}px`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 800 });
    await page.route("**/e2e/reader-body.html", (route) =>
      route.fulfill({ contentType: "text/html", body }),
    );
    await page.goto("/e2e/header-fixture.html?view=reader&long=1");
    const reader = openReader(page);
    await expect(reader.locator(".article-body a")).toHaveText(url);
    await expect
      .poll(() =>
        reader.evaluate((root) => {
          const article = root.querySelector(".article");
          const scroller = root.querySelector(".reader-scroll");
          if (!article || !scroller) return ["missing the article"];
          const measure = article.getBoundingClientRect();
          const overflowing: string[] = [];
          if (scroller.scrollWidth > scroller.clientWidth)
            overflowing.push(
              `.reader-scroll scrolls ${scroller.scrollWidth}px`,
            );
          for (const selector of [
            ".article h1",
            ".byline",
            ".article-summary p",
            ".article-body p",
          ]) {
            const elements = root.querySelectorAll(selector);
            if (elements.length === 0) overflowing.push(`no ${selector}`);
            for (const element of elements) {
              const box = element.getBoundingClientRect();
              if (
                box.width === 0 ||
                element.scrollWidth > element.clientWidth ||
                box.right > measure.right + 0.5
              )
                overflowing.push(
                  `${selector} ${element.scrollWidth}px in ${element.clientWidth}px, right ${box.right} past ${measure.right}`,
                );
            }
          }
          return overflowing;
        }),
      )
      .toEqual([]);
  });
}
