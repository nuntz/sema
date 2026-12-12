import { createEffect, onCleanup, onMount } from "solid-js";

/**
 * Fits one line of a cell's bottom line to its measured width (#181), as the
 * action row follows its measured band (#179): on every resize of `line`, when
 * fonts load, and whenever `track` changes, it writes each of `forms` in turn
 * to `line`'s `attribute` and keeps the first that `fits` reads back as
 * whole. The last form is the fallback, kept untried. A form changes only what
 * is inside `line`, never `line`'s own box, which its cell sizes, so fitting
 * never resizes what it watches.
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
    const observer = new ResizeObserver(refit);
    observer.observe(element);
    document.fonts?.addEventListener("loadingdone", refit);
    onCleanup(() => {
      observer.disconnect();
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
