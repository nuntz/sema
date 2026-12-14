import { animationsFinished } from "./animations";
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
