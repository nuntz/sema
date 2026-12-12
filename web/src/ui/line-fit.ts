import { createEffect, onCleanup, onMount } from "solid-js";

/**
 * Fits one line of a cell's bottom line to its measured width (#181), as the
 * action row follows its measured band (#179): on every resize of `line`, on
 * every change to what is inside it (a part that comes or goes, such as the
 * unread dot leaving, or text that changes, such as an age gaining a digit),
 * when fonts load, and whenever `track` changes, it writes each of `forms` in
 * turn to `line`'s `attribute` and keeps the first that `fits` reads back as
 * whole. The last form is the fallback, kept untried. A form changes only
 * `line`'s own attribute, which the content watch ignores, and never `line`'s
 * box, which its cell sizes, so fitting never sets off its own watch.
 */
export function createLineFit(
  line: () => HTMLElement | undefined,
  attribute: string,
  forms: readonly string[],
  fits: (line: HTMLElement) => boolean,
  track?: () => unknown,
) {
  const refit = () => {
    const element = line();
    if (!element?.isConnected) return;
    for (const form of forms.slice(0, -1)) {
      element.setAttribute(attribute, form);
      if (fits(element)) return;
    }
    element.setAttribute(attribute, forms[forms.length - 1]);
  };
  onMount(() => {
    const element = line();
    if (!element) return;
    const resize = new ResizeObserver(refit);
    resize.observe(element);
    const content = new MutationObserver(refit);
    content.observe(element, {
      childList: true,
      subtree: true,
      characterData: true,
    });
    document.fonts?.addEventListener("loadingdone", refit);
    onCleanup(() => {
      resize.disconnect();
      content.disconnect();
      document.fonts?.removeEventListener("loadingdone", refit);
    });
  });
  createEffect(() => {
    track?.();
    refit();
  });
}

/** Whether `element`'s text is set whole, with nothing cut or ellipsed. */
export const fitsWhole = (element: Element | null) =>
  !!element && element.scrollWidth <= element.clientWidth;

/**
 * Fits a mark that ends a cell's feed line, such as "✓ read" or a kept age,
 * so the feed name beside it is never cut: `forms` from the fullest to the
 * one that always fits, on `mark`'s line's `attribute` (#180, #181).
 */
export function createFeedLineFit(
  mark: () => HTMLElement,
  attribute: string,
  forms: readonly string[],
) {
  createLineFit(
    () => mark().parentElement ?? undefined,
    attribute,
    forms,
    (line) =>
      fitsWhole(line.querySelector(":scope > :is(.cell-feed, .story-feed)")),
  );
}
