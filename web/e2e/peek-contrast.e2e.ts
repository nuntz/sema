import { animationsFinished } from "./animations";
import { paintedTextContrast } from "./contrast";
import { openGrid } from "./grid-fixture";
import { expect, type Page, test } from "./test";
import { stubYouTube } from "./youtube-stub";

// The Peek's frame, through the App: it looks the same in both themes, and
// its bars stay readable over a zoomed image (#217).

/** Compares two screenshots pixel by pixel: the largest difference in any
 * channel, and how many distinct colours the first holds. */
function compare(page: Page, first: Buffer, second: Buffer) {
  return page.evaluate(
    async ([a, b]) => {
      const decode = async (data: string) => {
        const bytes = Uint8Array.from(atob(data), (c) => c.charCodeAt(0));
        const bitmap = await createImageBitmap(new Blob([bytes]));
        const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
        const context = canvas.getContext("2d");
        context?.drawImage(bitmap, 0, 0);
        return (
          context?.getImageData(0, 0, bitmap.width, bitmap.height).data ??
          new Uint8ClampedArray()
        );
      };
      const [left, right] = await Promise.all([decode(a), decode(b)]);
      let largest = left.length === right.length ? 0 : 255;
      const colours = new Set<number>();
      for (let i = 0; i < left.length; i += 4) {
        for (let c = 0; c < 3; c++)
          largest = Math.max(largest, Math.abs(left[i + c] - right[i + c]));
        if (colours.size < 64)
          colours.add((left[i] << 16) | (left[i + 1] << 8) | left[i + 2]);
      }
      return { largest, colours: colours.size };
    },
    [first.toString("base64"), second.toString("base64")],
  );
}

/** Screenshots the Peek's background, with everything drawn over its base
 * hidden, in the light theme and then the dark one. */
async function backgroundInBothThemes(page: Page, over: string) {
  await page.addStyleTag({
    content: `${over} { visibility: hidden !important; }`,
  });
  await animationsFinished(page.locator("html"), { subtree: true });
  const light = await page.screenshot();
  await page.emulateMedia({ colorScheme: "dark" });
  await animationsFinished(page.locator("html"), { subtree: true });
  const dark = await page.screenshot();
  return compare(page, light, dark);
}

// PD2-13: at 94% the page showed through the scrim, so the Peek composited
// rgb(20,22,22) in light against rgb(6,7,8) in dark, and the grid's images
// faintly showed behind it.
for (const width of [390, 1280]) {
  test.describe(`at ${width}px`, () => {
    test.use({ viewport: { width, height: 844 }, colorScheme: "light" });

    test("the image Peek's background composites the same pixels in light and dark", async ({
      page,
    }) => {
      await openGrid(page, "image");
      await page.keyboard.press("i");
      await expect(page.locator(".lb-overlay")).toBeVisible();
      // One flat colour, the same in both themes: nothing of the page shows.
      expect(
        await backgroundInBothThemes(page, ".lb-overlay > :not(.lb-scrim)"),
      ).toEqual({ largest: 0, colours: 1 });
    });

    test("the video Peek's background composites the same pixels in light and dark", async ({
      page,
    }) => {
      await stubYouTube(page);
      await openGrid(page, "youtube");
      await page.keyboard.press("i");
      await expect(page.locator(".video-stage iframe")).toHaveAttribute(
        "data-state",
        "1",
      );
      expect(await backgroundInBothThemes(page, ".video-stage")).toEqual({
        largest: 0,
        colours: 1,
      });
    });
  });
}

// PD2-6: over a zoomed white image the caption and the zoom ratio dropped to
// 4.40:1. While zoomed, the bars' backing strengthens so their text reaches
// 4.5:1 over any image (WCAG 1.4.3); idle dimming counts as hidden.
const images = {
  white: '<rect width="4000" height="2500" fill="#ffffff"/>',
  black: '<rect width="4000" height="2500" fill="#000000"/>',
  // Hard black and white stripes and squares, at the scale of a letter.
  busy: '<defs><pattern id="p" width="24" height="24" patternUnits="userSpaceOnUse"><rect width="24" height="24" fill="#fff"/><rect width="12" height="12" fill="#000"/><rect x="12" y="12" width="12" height="12" fill="#000"/><rect x="0" y="16" width="24" height="3" fill="#d02020"/></pattern></defs><rect width="4000" height="2500" fill="url(#p)"/>',
};
for (const [name, content] of Object.entries(images)) {
  test(`at 1280 zoomed over a ${name} image, the caption and zoom ratio reach 4.5:1`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 844 });
    const src = `/media/e2e-contrast/${name}.svg`;
    await page.route(`**${src}`, (route) =>
      route.fulfill({
        contentType: "image/svg+xml",
        body: `<svg xmlns="http://www.w3.org/2000/svg" width="4000" height="2500">${content}</svg>`,
      }),
    );
    await openGrid(page, "body", false, "M", {
      body: `<figure><img src="${src}" width="4000" height="2500" alt=""><figcaption>A ridge over the valley at dusk</figcaption></figure>`,
    });
    await page.keyboard.press("i");
    const overlay = page.locator(".lb-overlay");
    await expect(page.locator(".lb-image[data-decoded]")).toBeVisible();
    await page.keyboard.press("z");
    await expect(overlay).toHaveAttribute("data-zoom", "");
    // The image and both bars have landed; the minimap's fade is not theirs.
    for (const part of [".lb-frame", ".lb-top", ".lb-caption"])
      await animationsFinished(page.locator(part), { subtree: true });
    // The image fills the view, so it lies behind both bars.
    await expect
      .poll(async () => {
        const frame = await page.locator(".lb-frame").boundingBox();
        return (
          (frame?.y ?? 0) < 0 && (frame?.y ?? 0) + (frame?.height ?? 0) > 844
        );
      })
      .toBe(true);
    // Awake: a pointer moving brings the bars back for 3s, and they land
    // within that even at a tenth of their speed.
    await page.mouse.move(640, 400);
    await page.mouse.move(650, 410);
    await expect(overlay).not.toHaveAttribute("data-idle", "");
    await animationsFinished(page.locator(".lb-top"));
    const caption = await paintedTextContrast(page.locator("#lb-caption"));
    const ratio = await paintedTextContrast(page.locator(".lb-ratio"));
    await expect(overlay).not.toHaveAttribute("data-idle", "");
    expect(caption, "caption").toBeGreaterThanOrEqual(4.5);
    expect(ratio, "zoom ratio").toBeGreaterThanOrEqual(4.5);
  });
}
