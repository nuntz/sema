import { createEffect, createSignal, onCleanup } from "solid-js";
import { compactHeaderMaxWidth } from "../viewport";
import {
  fitHeaderRow,
  type HeaderFit,
  type HeaderRowWidths,
  type MoreControl,
  scopeNameFloor,
  scopeNameMax,
} from "./header-fit";

const nothingMoved: HeaderFit = {
  segmentsOut: false,
  moved: [],
  nameWidth: undefined,
};

const px = (value: string) => Number.parseFloat(value) || 0;
const laidOut = (element: Element) =>
  element.getClientRects().length > 0 &&
  !["absolute", "fixed"].includes(getComputedStyle(element).position);
/** An element's width with its own margins. */
const outer = (element: Element) => {
  const style = getComputedStyle(element);
  return (
    element.getBoundingClientRect().width +
    px(style.marginLeft) +
    px(style.marginRight)
  );
};

let measureCanvas: HTMLCanvasElement | undefined;
/** The ellipsis an overflowing name ends in, in `element`'s font. */
function ellipsisWidth(element: Element) {
  measureCanvas ??= document.createElement("canvas");
  const context = measureCanvas.getContext("2d");
  if (!context) return 0;
  context.font = getComputedStyle(element).font;
  return context.measureText("…").width;
}

/** The width of the first `end` characters of `element`'s text, set whole. */
function textWidth(element: Element, end: number) {
  const text = element.firstChild;
  if (!(text instanceof Text)) return element.scrollWidth;
  const range = document.createRange();
  range.setStart(text, 0);
  range.setEnd(text, Math.min(end, text.length));
  return range.getBoundingClientRect().width;
}

/** The Scope's name at its widest and at its floor, ellipsis included where
 * it is cut, and whether its widest is cut. */
function nameWidths(name: Element) {
  const length = name.textContent?.length ?? 0;
  const cut = (characters: number) =>
    textWidth(name, characters) + ellipsisWidth(name) + 0.5;
  const capped = length > scopeNameMax;
  const whole = capped ? cut(scopeNameMax) : textWidth(name, length);
  return {
    whole,
    floor:
      length > scopeNameFloor ? Math.min(whole, cut(scopeNameFloor)) : whole,
    capped,
  };
}

const movable = (element: Element): MoreControl | undefined => {
  if (element.querySelector(":scope > .theme-toggle")) return "theme";
  if (element.querySelector(":scope > .archive-toggle")) return "archive";
  if (element.querySelector(":scope > .settings-trigger")) return "settings";
  return undefined;
};

/** Reads the grid header's row in its whole state, every step undone. */
function measure(header: HTMLElement) {
  const headerStyle = getComputedStyle(header);
  const widths: HeaderRowWidths = {
    viewport: window.innerWidth,
    row:
      header.getBoundingClientRect().width -
      px(headerStyle.paddingLeft) -
      px(headerStyle.paddingRight),
    fixed: 0,
    searchOpen: false,
    segments: 0,
    theme: 0,
    archive: 0,
    settings: 0,
    more: 0,
  };
  const add = (element: Element, gap: number) => {
    const style = getComputedStyle(element);
    const width = outer(element) + gap;
    const control = movable(element);
    if (control) widths[control] += width;
    // The divider before the theme toggle and Feeds & settings leaves with
    // the last of them (#196).
    else if (element.matches(".header-tools-divider")) widths.settings += width;
    else if (element.matches(".grid-overflow-trigger")) widths.more += width;
    else if (
      element.matches(".header-display-controls:has(.header-segments)")
    ) {
      // The brand-to-next gap stays when the segments leave.
      widths.segments += width - px(style.marginLeft);
      widths.fixed += px(style.marginLeft);
    } else if (element.matches(".header-spacer"))
      widths.fixed += px(style.minWidth) + gap;
    else if (element.matches(".header-filter-summary, .archive-chip")) {
      // Their words yield before the Scope's name (#102, #104), so the fit
      // counts them without.
      const words = element.querySelector(
        ":scope > :is(.header-filter-summary__label, .archive-chip__label)",
      );
      widths.fixed += width - (words && laidOut(words) ? outer(words) : 0);
    } else if (element.matches(".search-slot")) {
      // Its width may be mid-transition, so it counts the width it is going to.
      const open = element.classList.contains("open");
      widths.searchOpen = open;
      widths.fixed +=
        px(style.getPropertyValue(open ? "--search-slot" : "--control-h")) +
        px(style.marginLeft) +
        px(style.marginRight) +
        gap;
    } else widths.fixed += width;
  };
  for (const child of header.children) {
    if (!laidOut(child)) continue;
    if (!child.matches(".header-tools")) {
      add(child, 0);
      continue;
    }
    const style = getComputedStyle(child);
    widths.fixed += px(style.marginLeft) + px(style.marginRight);
    const gap = px(style.columnGap);
    const tools = [...child.children].filter(laidOut);
    for (const [index, tool] of tools.entries()) add(tool, index ? gap : 0);
  }
  const name = header.querySelector(".active-tag-chip .tag-chip-name");
  if (!name || !laidOut(name)) return { widths, capped: false };
  const { whole, floor, capped } = nameWidths(name);
  widths.fixed -= name.getBoundingClientRect().width;
  widths.name = { whole, floor };
  return { widths, capped };
}

/**
 * Fits the grid header's row through `fitHeaderRow` (#192) while `active`
 * holds: on every resize of the header, every change to what it holds (a
 * Scope set, Search opening, the Archive), and when fonts load. Each step is a
 * token of the header's `data-fit`, which styles.css keys on: `segments`, the
 * controls moved into More (`theme`, `archive`, `settings`), and `more` while
 * anything is in it. The Scope's name takes `--scope-name-w`. To measure, the
 * header briefly takes `data-fit="measure"`, every step undone and More shown,
 * within one task, so nothing paints between. Inactive, the header carries
 * neither and the fit reads as nothing moved. From 431 to 859px it counts
 * the filter summary and the Archive control without their words, which
 * yield first, and holds while an open Search takes the row (#196).
 */
export function createGridHeaderFit(
  header: () => HTMLElement | undefined,
  active: () => boolean,
): () => HeaderFit {
  const [fit, setFit] = createSignal(nothingMoved, {
    equals: (a, b) => JSON.stringify(a) === JSON.stringify(b),
  });
  createEffect(() => {
    const element = header();
    const on = active();
    if (!element) return;
    const refit = () => {
      if (!element.isConnected) return;
      if (!on) {
        delete element.dataset.fit;
        element.style.removeProperty("--scope-name-w");
        setFit(nothingMoved);
        return;
      }
      // Below 860px an open Search takes the whole row (#196): the fit holds
      // what it found for the closed row, which comes back as Search closes.
      if (
        window.innerWidth < compactHeaderMaxWidth &&
        element.querySelector(".search-slot.open")
      )
        return;
      element.dataset.fit = "measure";
      const { widths, capped } = measure(element);
      const next = fitHeaderRow(widths);
      element.dataset.fit = [
        next.segmentsOut ? "segments" : "",
        ...next.moved,
        next.moved.length ? "more" : "",
      ]
        .filter(Boolean)
        .join(" ");
      if (next.nameWidth === undefined)
        element.style.removeProperty("--scope-name-w");
      else
        element.style.setProperty(
          "--scope-name-w",
          next.nameWidth >= (widths.name?.whole ?? 0) && !capped
            ? "none"
            : `${next.nameWidth}px`,
        );
      setFit(next);
    };
    refit();
    const resize = new ResizeObserver(refit);
    resize.observe(element);
    // What the row holds; the fit writes only attributes, which this ignores.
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
  return fit;
}
