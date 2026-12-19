import type { Page } from "@playwright/test";

export type ShownWindow = Window & {
  shownPeekFrame?: () => number[] | undefined;
};

/** Gives the page `shownPeekFrame()`, the part of the Peek's frame that shows
 * once its crop is applied, as left, top, width and height: a cell shows a
 * crop of its image, so that part, not the whole frame, is what lies over the
 * cell as a Peek opens or closes. Undefined with no Peek open. */
export function provideShownFrame(page: Page) {
  return page.evaluate(() => {
    (window as ShownWindow).shownPeekFrame = () => {
      const frame = document.querySelector(".lb-frame");
      if (!frame) return;
      const box = frame.getBoundingClientRect();
      // As computed: one to four percentages, the missing ones mirrored.
      const [top = 0, right = top, bottom = top, left = right] = (
        /inset\(([\d.e%\s-]+)/.exec(getComputedStyle(frame).clipPath)?.[1] ?? ""
      )
        .split(/\s+/)
        .filter(Boolean)
        .map((value) => Number.parseFloat(value) / 100);
      return [
        box.left + box.width * left,
        box.top + box.height * top,
        box.width * (1 - left - right),
        box.height * (1 - top - bottom),
      ];
    };
  });
}

/** How far the part of the Peek's frame that shows sits from the element at
 * `origin`, to the pixel: all zero where a growing open starts. A string says
 * what is missing. */
export async function offOrigin(page: Page, origin: string) {
  await provideShownFrame(page);
  return page.evaluate((origin) => {
    const shown = (window as ShownWindow).shownPeekFrame?.();
    const from = document.querySelector(origin)?.getBoundingClientRect();
    if (!shown || !from) return `missing the frame or ${origin}`;
    return [from.left, from.top, from.width, from.height].map(
      (value, index) => Math.round(shown[index] - value) || 0,
    );
  }, origin);
}
