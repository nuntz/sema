import { itemCounts, stubGridAPI } from "./grid-header";
import { nextPageTop } from "./grid-paging";
import { expect, test } from "./test";

test("grid image explicitly decodes after its deferred source loads", async ({
  page,
}) => {
  await page.addInitScript(() => {
    const decode = HTMLImageElement.prototype.decode;
    HTMLImageElement.prototype.decode = function () {
      this.setAttribute("data-decode-source", this.currentSrc);
      return decode.call(this);
    };
  });
  await page.goto("/e2e/image-loading-fixture.html");
  const image = page.getByAltText("Boundary image");
  await expect(image).not.toHaveAttribute("src");
  await expect(image).not.toHaveAttribute("data-decode-source");

  await image.evaluate((element) => {
    element.style.top = "0px";
  });
  await expect(image).toHaveAttribute(
    "data-decode-source",
    /\/sema-mark\.svg$/,
  );
});

test("grid image loads when it touches the visibility margin", async ({
  page,
}) => {
  await page.goto("/e2e/image-loading-fixture.html");
  const image = page.getByAltText("Boundary image");
  // Wait for the browser's initial intersection delivery outside the margin.
  await image.evaluate(
    (element) =>
      new Promise<void>((resolve) => {
        const observer = new IntersectionObserver(
          () => {
            observer.disconnect();
            resolve();
          },
          {
            root: element.closest(".grid-scroll"),
            rootMargin: "100px 0px 500px 0px",
          },
        );
        observer.observe(element);
      }),
  );
  await expect(image).not.toHaveAttribute("src");
  await image.evaluate((element) => {
    element.style.top = "900px";
  });
  await expect(image).toHaveAttribute("src", "/sema-mark.svg");
  await expect
    .poll(() =>
      image.evaluate((element) => (element as HTMLImageElement).naturalWidth),
    )
    .toBeGreaterThan(0);
});

// #178: a long sitting in All, every state mixed, paged by Space.
const feeds = [
  {
    feed_id: "daily",
    title: "Daily",
    url: "https://example.com/feed",
    connector: "rss",
    tags: [],
    item_count: 300,
  },
];
const sittingItems = Array.from({ length: 300 }, (_, index) => ({
  item_id: `item-${index}`,
  feed_id: "daily",
  feed_title: "Daily",
  connector: "rss",
  url: `https://example.com/items/${index}`,
  title: `A fixture Item long enough to wrap, number ${index}`,
  summary: "Fixture summary text.",
  summary_source: "feed",
  published_ts: new Date(
    Date.UTC(2026, 8, 7, 18) - index * 60_000,
  ).toISOString(),
  fetched_ts: new Date(Date.UTC(2026, 8, 7, 18) - index * 60_000).toISOString(),
  has_body: index % 2 === 0,
  extract_quality: 0.8,
  score: 1 - index / 400,
  size: index % 7 === 0 ? "L" : index % 3 === 0 ? "M" : "S",
  // Text-only Items between the photos, as a real sitting has.
  ...(index % 9 === 4
    ? {}
    : {
        media_url: `/media/e2e/lightbox-images/${(index % 3) + 1}.svg?item=${index}`,
        media_type: index % 13 === 0 ? "video" : "image",
        media_w: index % 4 === 0 ? 1000 : 1600,
        media_h: index % 4 === 0 ? 1400 : 1000,
      }),
  read: index % 5 === 1,
  signal: index % 17 === 0 ? 1 : 0,
  hearted: index % 17 === 0,
}));

test("photos inside the viewport load after each Space page through All", async ({
  page,
}) => {
  // 27 pages of about 300ms of scroll each: about 19s alone, 34s beside 11
  // more runs of it.
  test.setTimeout(90_000);
  await page.setViewportSize({ width: 1280, height: 800 });
  await stubGridAPI(page, {
    feeds: () => feeds,
    counts: () => itemCounts(feeds),
    items: () => sittingItems,
  });
  await page.goto("/");
  const grid = page.locator(".grid-scroll");
  await expect(grid.locator(".grid-cell").first()).toBeVisible();
  // Photos inside the scroller's box with no source, by Item.
  const stranded = () =>
    grid.evaluate((scroller) => {
      const view = scroller.getBoundingClientRect();
      return Array.from(scroller.querySelectorAll<HTMLImageElement>("img"))
        .filter((image) => {
          if (!image.closest(".grid-cell")) return false;
          const box = image.getBoundingClientRect();
          return (
            box.width > 0 &&
            box.height > 0 &&
            box.bottom > view.top &&
            box.top < view.bottom
          );
        })
        .filter((image) => !image.getAttribute("src"))
        .map((image) =>
          image.closest(".grid-cell")?.getAttribute("data-item-id"),
        );
    });
  const atEnd = () =>
    grid.evaluate(
      (element) =>
        element.scrollTop + element.clientHeight >= element.scrollHeight - 1,
    );
  await expect.poll(stranded, { timeout: 1_000 }).toEqual([]);
  let pages = 0;
  while (!(await atEnd())) {
    // The grid scripts its page scroll, so wait for where it lands.
    const target = await nextPageTop(grid);
    await page.keyboard.press("Space");
    await expect
      .poll(() => grid.evaluate((element) => element.scrollTop), {
        // Most of the test is these waits: check each frame or so.
        intervals: [50],
      })
      .toBe(target);
    pages++;
    await expect
      .poll(stranded, { timeout: 1_000, message: `after page ${pages}` })
      .toEqual([]);
  }
  // The sitting ran to the end of the 300 Items.
  expect(pages).toBeGreaterThan(10);
  await expect(grid.locator('[data-item-id="item-299"]')).toBeAttached();
});
