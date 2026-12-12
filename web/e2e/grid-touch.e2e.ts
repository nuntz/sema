import { animationsFinished } from "./animations";
import { openGrid } from "./grid-fixture";
import { expect, type Page, test } from "./test";

// The grid cell under a finger (#177): releasing the long press that opened
// the sheet acts on nothing in it, a hover a touch leaves behind reveals no
// action row, a video's Play takes a 44px target, and a press shows its
// scale.

const anySheet = (page: Page) =>
  page.getByRole("dialog", { name: /^Actions for / });

/** Holds a finger at `press` until the sheet opens, and returns the release,
 * so a step can look under the finger before lifting it. */
async function holdUntilSheet(page: Page, press: { x: number; y: number }) {
  const session = await page.context().newCDPSession(page);
  await session.send("Input.dispatchTouchEvent", {
    type: "touchStart",
    touchPoints: [press],
  });
  await expect(anySheet(page)).toBeVisible();
  return async () => {
    await session.send("Input.dispatchTouchEvent", {
      type: "touchEnd",
      touchPoints: [],
    });
    await session.detach();
  };
}

/** The label of the sheet row at `point`. */
const rowAt = (page: Page, point: { x: number; y: number }) =>
  page.evaluate(
    ({ x, y }) =>
      document
        .elementFromPoint(x, y)
        ?.closest(".action-sheet button")
        ?.textContent?.trim() ?? "",
    point,
  );

/** A point inside a cell and inside the sheet's `row` as it opens for that
 * cell, found by opening each cell's sheet by key and closing it again, so
 * a long press there opens the row under the finger. */
async function pointOnRow(page: Page, row: string) {
  const cells = page.locator(".grid-row > .grid-cell");
  for (const cell of await cells.all()) {
    await cell.locator(".cell-main").focus();
    await page.keyboard.press("Shift+F10");
    const sheet = anySheet(page);
    const target = sheet.getByRole("button", { name: row, exact: true });
    await expect(target).toBeVisible();
    await animationsFinished(sheet);
    const [rowBox, cellBox] = await Promise.all([
      target.boundingBox(),
      cell.boundingBox(),
    ]);
    await page.keyboard.press("Escape");
    await expect(sheet).toHaveCount(0);
    if (!rowBox || !cellBox) throw new Error("Missing bounds");
    const top = Math.max(rowBox.y, cellBox.y);
    const bottom = Math.min(
      rowBox.y + rowBox.height,
      cellBox.y + cellBox.height,
    );
    const left = Math.max(rowBox.x, cellBox.x);
    const right = Math.min(rowBox.x + rowBox.width, cellBox.x + cellBox.width);
    if (bottom - top >= 16 && right - left >= 16)
      return { x: (left + right) / 2, y: (top + bottom) / 2 };
  }
  throw new Error(`No cell lies under the ${row} row`);
}

test.describe("a long press under touch", () => {
  test.use({ hasTouch: true });

  // Three cells, so at each width some cell lies under each row as its
  // sheet opens.
  for (const [width, rows] of [
    [390, ["Boost", "Keep", "Open original"]],
    [1280, ["Boost", "View images", "Open original"]],
  ] as const)
    for (const row of rows)
      test(`releasing over ${row} at ${width}px leaves the sheet open, and a later tap acts`, async ({
        page,
      }) => {
        await page.setViewportSize({ width, height: 640 });
        const { mutations } = await openGrid(page, "image", false, "L", {
          second: true,
          third: true,
        });
        const press = await pointOnRow(page, row);
        const pages: string[] = [];
        page.context().on("page", (opened) => pages.push(opened.url()));

        const release = await holdUntilSheet(page, press);
        const sheet = anySheet(page);
        // The row has opened under the finger, so the release lands on it.
        await expect.poll(() => rowAt(page, press)).toBe(row);
        await release();
        // A Signal lands two frames after its row closes the sheet, and a
        // new tab opens a task later, so wait past both before reading.
        await page.evaluate(
          () =>
            new Promise((done) =>
              requestAnimationFrame(() =>
                requestAnimationFrame(() => setTimeout(done, 100)),
              ),
            ),
        );
        await expect(sheet).toBeVisible();
        await expect(page.locator(".lb-overlay")).toHaveCount(0);
        expect(mutations).toEqual([]);
        expect(pages).toEqual([]);

        // A tap that starts inside the sheet acts.
        await sheet.getByRole("button", { name: row, exact: true }).tap();
        await expect(sheet).toHaveCount(0);
        if (row === "Boost" || row === "Keep")
          await expect.poll(() => mutations.length).toBe(1);
      });
});
