import { mediaSurface } from "./palette";
import { expect, type Locator, type Page } from "./test";

// Shared by the specs that check a cell whose photo fails against the same
// cell with its photo: the grid's in `failed-photo.e2e.ts`, result and Similar
// cells' in `search-cells.e2e.ts` (#96, #186).

/** The photo that loads or fails, by what the page was told to answer. */
export const photoURL = "/missing-lead.svg";

/** Answers `photoURL` with a photo, or with a 404. */
export const answerPhoto = (page: Page, answer: "photo" | "404") =>
  page.route(`**${photoURL}`, (route) =>
    answer === "photo"
      ? route.fulfill({
          contentType: "image/svg+xml",
          body: '<svg xmlns="http://www.w3.org/2000/svg" width="320" height="180"><rect width="320" height="180" fill="#888"/></svg>',
        })
      : route.fulfill({ status: 404 }),
  );

/** Waits until every one of `cells` shows its photo. */
export const expectPhotosLoaded = (cells: Locator) =>
  expect
    .poll(() =>
      cells.evaluateAll((all) =>
        all.flatMap((cell) =>
          cell.querySelector("img")?.naturalWidth
            ? []
            : [`${cell.querySelector("h2")?.textContent}: no photo`],
        ),
      ),
    )
    .toEqual([]);

/** Waits until every one of `cells` has a failed photo, hidden over the dark
 * media surface, and a Video Item's still shows its Play. */
export const expectPhotosFailed = (cells: Locator) =>
  expect
    .poll(() =>
      cells.evaluateAll(
        (all, surface) =>
          all.flatMap((cell) => {
            const name = cell.querySelector("h2")?.textContent;
            const img = cell.querySelector("img");
            if (
              !img?.getAttribute("src") ||
              !img.complete ||
              img.naturalWidth > 0
            )
              return [`${name}: its photo hasn't failed`];
            const seen = { visibilityProperty: true, opacityProperty: true };
            const problems: string[] = [];
            if (img.checkVisibility(seen))
              problems.push(`${name}: shows a broken img`);
            const background = getComputedStyle(cell).backgroundColor;
            if (background !== surface)
              problems.push(`${name}: ${background} behind the failed photo`);
            if (
              cell.matches(".video-cell") &&
              !cell.querySelector(".video-play")?.checkVisibility(seen)
            )
              problems.push(`${name}: hides its Play`);
            return problems;
          }),
        mediaSurface,
      ),
    )
    .toEqual([]);

/** Each cell's height, and its Play's place in it. */
const geometry = (cells: Locator) =>
  cells.evaluateAll((all) =>
    all.map((cell) => {
      const box = cell.getBoundingClientRect();
      const play = cell.querySelector(".video-play")?.getBoundingClientRect();
      return JSON.stringify({
        cell: cell.querySelector("h2")?.textContent,
        height: Math.round(box.height),
        play:
          play && [play.left - box.left, play.top - box.top].map(Math.round),
      });
    }),
  );

/** Waits until `failed` and `loaded`, the same cells on two pages, agree on
 * every height and Play. Both are read on each try, since a ResizeObserver
 * places each Play after its cell lays out. */
export const expectSameGeometry = (failed: Locator, loaded: Locator) =>
  expect
    .poll(async () => {
      const [now, before] = [await geometry(failed), await geometry(loaded)];
      if (now.length === 0 || now.length !== before.length)
        return [`${now.length} failed cells, ${before.length} loaded`];
      return now.flatMap((cell, index) =>
        cell === before[index] ? [] : [{ failed: cell, loaded: before[index] }],
      );
    })
    .toEqual([]);
