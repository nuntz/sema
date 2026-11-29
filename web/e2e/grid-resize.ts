import { expect, type Page } from "./test";

// Resizes the page and waits until the grid has laid out for its new size.
// The grid relays out from a ResizeObserver a frame or more after the resize,
// replacing its cells, so a read before then sees cells about to be detached
// (#57). Its canvas also ends a viewport below the last row, so a height-only
// resize moves the end of the grid (#58). Resizing before the grid renders
// needs no wait.
export async function resizeGrid(page: Page, width: number, height: number) {
  await page.setViewportSize({ width, height });
  await expect
    .poll(() =>
      page.locator(".grid-scroll").evaluate((grid: HTMLElement) => {
        const laidOut = `${grid.dataset.layoutWidth}x${grid.dataset.layoutHeight}`;
        const now = `${grid.clientWidth}x${grid.clientHeight}`;
        return laidOut === now
          ? "laid out"
          : `laid out for ${laidOut}px, now ${now}px`;
      }),
    )
    .toBe("laid out");
}

// The width a classic scrollbar takes from the grid, so a test can size the
// viewport for a grid width. The scrollbar comes with the rows' overflow, so
// a read before the cells render, or before an L Story's Lead is measured,
// can miss it. It is read once the grid is laid out for the width it has,
// every L Lead is measured, and two reads in a row agree.
export async function gridScrollbar(page: Page): Promise<number> {
  let previous: number | undefined;
  let scrollbar = Number.NaN;
  await expect
    .poll(async () => {
      const read = await page
        .locator(".grid-scroll")
        .evaluate((grid: HTMLElement) => ({
          cells: grid.querySelectorAll(".grid-row > .grid-cell").length,
          layoutWidth: grid.dataset.layoutWidth,
          clientWidth: grid.clientWidth,
          unmeasured: grid.querySelectorAll(
            ".grid-row > [data-story-id].size-l:not([data-lead-measured])",
          ).length,
          scrollbar: grid.offsetWidth - grid.clientWidth,
        }));
      const settled =
        read.cells > 0 &&
        read.layoutWidth === String(read.clientWidth) &&
        read.unmeasured === 0 &&
        read.scrollbar === previous;
      previous = read.scrollbar;
      if (!settled) return JSON.stringify(read);
      scrollbar = read.scrollbar;
      return "settled";
    })
    .toBe("settled");
  return scrollbar;
}
