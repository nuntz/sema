import { animationsFinished } from "./animations";
import { openGrid } from "./grid-fixture";
import { expect, type Locator, type Page, test } from "./test";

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
        await expect(sheet).toBeVisible();

        // A tap that starts inside the sheet acts, and acts once: had the
        // release acted, its row would have closed the sheet, and a Signal,
        // a Keep or a tab would count twice.
        await sheet.getByRole("button", { name: row, exact: true }).tap();
        await expect(sheet).toHaveCount(0);
        if (row === "Boost" || row === "Keep")
          await expect.poll(() => mutations.length).toBe(1);
        else expect(mutations).toEqual([]);
        if (row === "Open original")
          await expect.poll(() => pages.length).toBe(1);
        else expect(pages).toEqual([]);
      });
});

/** Forces `:hover` on the element `selector` matches, as a touch leaves it
 * stuck, until the returned release. */
async function forceHover(page: Page, selector: string) {
  const session = await page.context().newCDPSession(page);
  await session.send("DOM.enable");
  await session.send("CSS.enable");
  const { root } = await session.send("DOM.getDocument");
  const { nodeId } = await session.send("DOM.querySelector", {
    nodeId: root.nodeId,
    selector,
  });
  await session.send("CSS.forcePseudoState", {
    nodeId,
    forcedPseudoClasses: ["hover"],
  });
  return () => session.detach();
}

/** Each action button's opacity, and whether the row paints a tray. */
const actionRow = (cell: Locator) =>
  cell.evaluate((cell) => {
    const row = cell.querySelector<HTMLElement>(".cell-actions");
    if (!row) return { buttons: [] as string[], tray: false };
    return {
      buttons: [...row.querySelectorAll("button")].map(
        (button) => getComputedStyle(button).opacity,
      ),
      tray: !/rgba\(.*, 0\)|transparent/.test(
        getComputedStyle(row).backgroundColor,
      ),
    };
  });

// A text cell, an image cell, and a Story with and without a photo.
const hoverCells = [
  { name: "a text cell", kind: "body", story: false, tray: true },
  { name: "an image cell", kind: "image", story: false, tray: false },
  { name: "a text Story", kind: "body", story: true, tray: true },
  { name: "a photo Story", kind: "image", story: true, tray: false },
];

test.describe("a hover a touch leaves behind", () => {
  test.use({ hasTouch: true });

  for (const { name, kind, story } of hoverCells)
    test(`shows no action row on ${name} at 1280px`, async ({ page }) => {
      await page.emulateMedia({ reducedMotion: "reduce" });
      await page.setViewportSize({ width: 1280, height: 800 });
      // openGrid focuses the cell, as a tap does before its reader opens.
      const { cell } = await openGrid(page, kind, false, "L", { story });
      await expect(cell.locator(".cell-actions button").first()).toBeAttached();
      const surface = () =>
        cell.evaluate((cell) => getComputedStyle(cell).backgroundColor);
      const rest = await surface();
      const release = await forceHover(
        page,
        story ? '[data-story-id="peek-story"]' : '[data-item-id="peek"]',
      );
      // The cell takes its hover surface, so the hover holds.
      await expect.poll(surface).not.toBe(rest);
      // Past the row's fade, had it started with the hover surface.
      await animationsFinished(cell, { subtree: true });
      const { buttons } = await actionRow(cell);
      expect(buttons.length).toBeGreaterThan(0);
      expect(buttons.every((opacity) => opacity === "0")).toBe(true);
      await release();
    });
});

test.describe("a mouse hover", () => {
  for (const { name, kind, story, tray } of hoverCells)
    test(`shows the action row${tray ? " on its tray" : ""} on ${name} at 1280px`, async ({
      page,
    }) => {
      await page.emulateMedia({ reducedMotion: "reduce" });
      await page.setViewportSize({ width: 1280, height: 800 });
      const { cell } = await openGrid(page, kind, false, "L", { story });
      await page.evaluate(() => (document.activeElement as HTMLElement).blur());
      await cell.hover();
      await expect
        .poll(() => actionRow(cell))
        .toEqual({
          buttons: expect.arrayContaining(["1"]),
          tray,
        });
      const { buttons } = await actionRow(cell);
      expect(buttons.every((opacity) => opacity === "1")).toBe(true);
    });
});

/** The box of points where a tap lands on `target`, read point by point
 * around its drawn box, or why it isn't one box. */
const hitBox = (target: Locator) =>
  target.evaluate((target) => {
    const drawn = target.getBoundingClientRect();
    const reach = 24;
    const hits: { x: number; y: number }[] = [];
    for (let y = drawn.top - reach; y <= drawn.bottom + reach; y++)
      for (let x = drawn.left - reach; x <= drawn.right + reach; x++) {
        const hit = document.elementFromPoint(x, y);
        if (hit && target.contains(hit)) hits.push({ x, y });
      }
    if (!hits.length) return { width: 0, height: 0, holes: 0 };
    const xs = hits.map(({ x }) => x);
    const ys = hits.map(({ y }) => y);
    const width = Math.max(...xs) - Math.min(...xs) + 1;
    const height = Math.max(...ys) - Math.min(...ys) + 1;
    return { width, height, holes: width * height - hits.length };
  });

test.describe("a video's Play under touch", () => {
  test.use({ hasTouch: true });

  for (const { width, place } of [
    { width: 1280, place: "centre" },
    { width: 390, place: "band" },
  ])
    test(`takes a 44px target on an S cell, in the ${place}, at ${width}px`, async ({
      page,
    }) => {
      await page.setViewportSize({ width, height: 800 });
      const { cell } = await openGrid(page, "youtube", false, "S");
      const play = cell.locator("button.video-play");
      await expect(play).toBeVisible();
      if (place === "band")
        await expect(play).toHaveAttribute("data-place", "band");
      else await expect(play).not.toHaveAttribute("data-place", "band");
      const box = await hitBox(play);
      expect(box.holes).toBe(0);
      expect(box.width).toBeGreaterThanOrEqual(44);
      expect(box.height).toBeGreaterThanOrEqual(44);
    });
});

/** Watches `cell` from its next pointerdown for twice the 80ms pressed delay,
 * and returns when it took the pressed class, if it did, and its transform
 * then or at the end. Motion is reduced, so the transform reads where it
 * lands. */
async function watchPress(cell: Locator) {
  await cell.evaluate((cell) => {
    (window as unknown as { press: Promise<unknown> }).press = new Promise(
      (resolve) => {
        cell.addEventListener(
          "pointerdown",
          () => {
            const start = performance.now();
            const read = (pressedAfter?: number) =>
              resolve({
                pressedAfter,
                transform: getComputedStyle(cell).transform,
              });
            const observer = new MutationObserver(() => {
              if (!cell.classList.contains("pressed")) return;
              observer.disconnect();
              read(performance.now() - start);
            });
            observer.observe(cell, {
              attributes: true,
              attributeFilter: ["class"],
            });
            setTimeout(() => {
              observer.disconnect();
              read();
            }, 160);
          },
          { once: true, capture: true },
        );
      },
    );
  });
  return () =>
    cell.evaluate(
      () =>
        (
          window as unknown as {
            press: Promise<{ pressedAfter?: number; transform: string }>;
          }
        ).press,
    );
}

test.describe("a press", () => {
  for (const width of [390, 1280]) {
    test.describe("under touch", () => {
      test.use({ hasTouch: true });

      test(`scales the cell to .97 after 80ms at ${width}px`, async ({
        page,
      }) => {
        await page.emulateMedia({ reducedMotion: "reduce" });
        await page.setViewportSize({ width, height: 800 });
        const { cell } = await openGrid(page);
        const box = await cell.boundingBox();
        if (!box) throw new Error("Missing cell bounds");
        const pressed = await watchPress(cell);
        const session = await page.context().newCDPSession(page);
        await session.send("Input.dispatchTouchEvent", {
          type: "touchStart",
          touchPoints: [
            { x: box.x + box.width / 2, y: box.y + box.height / 2 },
          ],
        });
        const { pressedAfter, transform } = await pressed();
        await session.send("Input.dispatchTouchEvent", {
          type: "touchEnd",
          touchPoints: [],
        });
        await session.detach();
        expect(pressedAfter).toBeGreaterThanOrEqual(80);
        expect(transform).toBe("matrix(0.97, 0, 0, 0.97, 0, 0)");
      });
    });

    test(`with a mouse leaves the cell unscaled at ${width}px`, async ({
      page,
    }) => {
      await page.emulateMedia({ reducedMotion: "reduce" });
      await page.setViewportSize({ width, height: 800 });
      const { cell } = await openGrid(page);
      const box = await cell.boundingBox();
      if (!box) throw new Error("Missing cell bounds");
      const pressed = await watchPress(cell);
      await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
      await page.mouse.down();
      const result = await pressed();
      await page.mouse.up();
      expect(result).toEqual({ pressedAfter: undefined, transform: "none" });
    });
  }
});
