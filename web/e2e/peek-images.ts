import type { Page } from "@playwright/test";

/** A flat image of the given size, as SVG. */
const sized = (width: number, height: number) =>
  `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}"><path fill="#52697c" d="M0 0h${width}v${height}H0z"/></svg>`;

/** Serves `/media/e2e/peek/<w>x<h>.svg` at that size, for a Peek's image
 * whose stored and decoded size a step names. */
export async function routeSizedImages(page: Page) {
  await page.route("**/media/e2e/peek/*.svg", (route) => {
    const [, width, height] =
      /(\d+)x(\d+)\.svg/.exec(route.request().url()) ?? [];
    return route.fulfill({
      contentType: "image/svg+xml",
      body: sized(Number(width), Number(height)),
    });
  });
}
