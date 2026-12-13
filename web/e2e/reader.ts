import { animationsFinished } from "./animations";
import type { Page } from "./test";

/** The reader once it is open. It stays mounted, and matches `.reader`, through
 * its 220ms exit, so `.reader` being visible passes on a reader on its way out:
 * a check that the reader stayed open can't fail, and one that a click opened
 * it passes on the previous reader (#69). `bun run lint` sends specs here
 * (no-closing-reader-visible.grit). */
export const openReader = (page: Page) => page.locator(".reader:not(.closing)");

/** Opens the reader fixture (`web/src/e2e/header-fixture.tsx`), which passes
 * the props App passes, for a spec that doesn't depend on App state: `params`
 * picks the fixture's Item, and `body`, when given, is its article body. Its
 * Lead Image is served, so it shows rather than collapsing as one that fails
 * to load does (#207). Returns the article body once the reader settles. */
export async function openFixtureReader(
  page: Page,
  { body, params = "" }: { body?: string; params?: string } = {},
) {
  await page.route("**/media/e2e/reader-media/*.svg", (route) =>
    route.fulfill({
      contentType: "image/svg+xml",
      body: '<svg xmlns="http://www.w3.org/2000/svg" width="640" height="360"><rect width="640" height="360" fill="#52697c"/></svg>',
    }),
  );
  if (body !== undefined)
    await page.route("**/e2e/reader-body.html", (route) =>
      route.fulfill({ contentType: "text/html", body }),
    );
  await page.goto(`/e2e/header-fixture.html?view=reader&${params}`);
  await page.locator(".app-header").waitFor();
  await animationsFinished(page.locator(".reader"));
  return openReader(page).locator(".article-body");
}

/** Dispatches one touch event at `x` on the reader's scroller, as a finger on
 * the reader would. */
export async function touchReader(page: Page, type: string, x: number) {
  return page.locator(".reader-scroll").evaluate(
    (target, { type, x }) => {
      const point = new Touch({
        identifier: 1,
        target,
        clientX: x,
        clientY: 300,
      });
      return target.dispatchEvent(
        new TouchEvent(type, {
          bubbles: true,
          cancelable: true,
          touches: type === "touchend" || type === "touchcancel" ? [] : [point],
          changedTouches: [point],
        }),
      );
    },
    { type, x },
  );
}

/** What the desktop reader header shows at its width: whether Send's label
 * shows, which other labels show, whether copy link, similar and original sit
 * in More, how many characters of the feed name show, whether the time-left
 * pill shows whole, and which parts overlap one another or leave the header. */
export function readerHeaderFit(page: Page) {
  return page.locator(".app-header--reader").evaluate(async (header) => {
    await document.fonts.ready;
    const shown = (element: Element | null | undefined) =>
      !!element &&
      element.getClientRects().length > 0 &&
      getComputedStyle(element).visibility !== "hidden";
    const labels = [
      ['[data-action="boost"]', ".chrome-btn__label"],
      ['[data-action="bury"]', ".chrome-btn__label"],
      [".chrome-btn--hold", ".chrome-btn__label"],
      ['[aria-label="Copy link"]', ".chrome-btn__label"],
      ['[aria-label="Similar"]', ".chrome-btn__label"],
      [".chrome-btn--original", ".chrome-btn__label"],
      [".chrome-btn--emphasis", "span"],
    ]
      .map(([control, label]) => header.querySelector(`${control} > ${label}`))
      .filter(shown)
      .map((label) => label?.textContent);
    const secondary = ["Copy link", "Similar", "Open original"].filter((name) =>
      shown(
        header.querySelector(
          `:scope > [aria-label="${name}"], :scope > * > [aria-label="${name}"]`,
        ),
      ),
    );

    const name = header.querySelector<HTMLElement>(".reader-crumb__source");
    const text = name?.firstChild;
    if (!name || !(text instanceof Text)) throw new Error("missing feed name");
    const clip = header.querySelector(".reader-crumb") ?? name;
    const nameCut =
      name.scrollWidth > name.clientWidth ||
      clip.scrollWidth > clip.clientWidth;
    const ellipsis = document.createElement("span");
    ellipsis.textContent = "…";
    ellipsis.style.cssText = `position:absolute;font:${getComputedStyle(name).font}`;
    document.body.append(ellipsis);
    const ellipsisWidth = ellipsis.getBoundingClientRect().width;
    ellipsis.remove();
    const limit =
      Math.min(
        name.getBoundingClientRect().right,
        clip.getBoundingClientRect().right,
      ) -
      (nameCut ? ellipsisWidth : 0) +
      0.5;
    const range = document.createRange();
    let nameShown = 0;
    while (shown(name) && nameShown < text.length) {
      range.setStart(text, nameShown);
      range.setEnd(text, nameShown + 1);
      if (range.getBoundingClientRect().right > limit) break;
      nameShown += 1;
    }

    const crumb = header.querySelector(".reader-crumb");
    const pill = header.querySelector<HTMLElement>(".reader-life .expiry-pill");
    let pillWhole: boolean | undefined;
    if (pill && crumb) {
      const box = pill.getBoundingClientRect();
      const within = crumb.getBoundingClientRect();
      pillWhole =
        pill.scrollWidth <= pill.clientWidth &&
        box.left >= within.left - 0.5 &&
        box.right <= within.right + 0.5;
    }

    const parts = [...header.querySelectorAll(":scope > *, .chrome-group > *")]
      .filter(
        (part) =>
          !part.matches(
            ".chrome-group, .read-progress, .reader-overflow-menu, .tooltip-wrap:first-child",
          ) && shown(part),
      )
      .map((part) => ({
        name:
          part.getAttribute("aria-label") ??
          String(part.className).split(" ")[0],
        box: part.getBoundingClientRect(),
      }))
      .filter(({ box }) => box.width > 0);
    const end =
      header.getBoundingClientRect().right -
      Number.parseFloat(getComputedStyle(header).paddingRight);
    const overlaps: string[] = [];
    for (const [index, a] of parts.entries()) {
      if (a.box.right > end + 0.5) overlaps.push(`${a.name} | header end`);
      for (const b of parts.slice(index + 1))
        if (
          Math.min(a.box.right, b.box.right) -
            Math.max(a.box.left, b.box.left) >
          0.5
        )
          overlaps.push(`${a.name} | ${b.name}`);
    }
    return {
      sendLabel: shown(
        header.querySelector('[data-action="send"] > .chrome-btn__label'),
      ),
      labels,
      secondary,
      more: shown(header.querySelector(".chrome-overflow")),
      nameShown,
      nameCut,
      pillWhole,
      overlaps,
    };
  });
}

export const everyLabel = [
  "boost",
  "bury",
  "keep",
  "copy link",
  "similar",
  "original",
  "next",
];

/** The rules a desktop reader header breaks: it gives up Send's label, then the other
 * labels, then moves copy link, similar and original into More, and only then
 * shrinks the feed name, never below 10 characters, and never clips the
 * time-left pill (#120, R3). */
export function headerYieldErrors(
  fit: Awaited<ReturnType<typeof readerHeaderFit>>,
  expiring: boolean,
) {
  const errors: string[] = [...fit.overlaps.map((pair) => `overlap: ${pair}`)];
  if (fit.nameShown < 10) errors.push(`feed name shows ${fit.nameShown}`);
  if (expiring && fit.pillWhole !== true) errors.push("pill clipped");
  if (fit.sendLabel && fit.labels.length < everyLabel.length)
    errors.push(`other labels yield before Send's: ${fit.labels}`);
  const inMore = fit.secondary.length === 0;
  if (inMore !== fit.more)
    errors.push(`More ${fit.more ? "shows" : "hidden"}: ${fit.secondary}`);
  if (fit.secondary.length !== 0 && fit.secondary.length !== 3)
    errors.push(`only part of copy link, similar, original: ${fit.secondary}`);
  if (inMore && (fit.labels.length > 0 || fit.sendLabel))
    errors.push(`moved into More before labels yield: ${fit.labels}`);
  if (fit.nameCut && !inMore) errors.push("feed name cut before More");
  return errors;
}
