import { compactHeaderMaxWidth, phoneViewportMaxWidth } from "../src/viewport";
import {
  animationsFinished,
  animationTimeline,
  startedAnimations,
} from "./animations";
import { textContrast } from "./contrast";
import { openGrid } from "./grid-fixture";
import { box } from "./grid-header";
import { expect, type Page, test } from "./test";

// The update notice (#142): a floating card under the header, or under the
// Tag strip below 860px, that never pushes the grid, and from 860px never
// covers a cell.

const notice = (page: Page) => page.locator(".update-notice");

/** Serves `build` as the deployed build, built `minutesAgo` before now. */
async function deploy(page: Page, build: string, minutesAgo = 0) {
  await page.unroute("**/version.json");
  await page.route("**/version.json", (route) =>
    route.fulfill({
      json: {
        build,
        builtAt: new Date(Date.now() - minutesAgo * 60_000).toISOString(),
      },
    }),
  );
}

/** Returns to the window, which checks for a new build. */
async function windowReturn(page: Page) {
  const checked = page.waitForResponse("**/version.json");
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await checked;
}

const widths = [
  390,
  phoneViewportMaxWidth - 1,
  phoneViewportMaxWidth,
  compactHeaderMaxWidth - 1,
  compactHeaderMaxWidth,
  1280,
];

for (const width of widths)
  test(`the card shows on top and leaves the grid in place at ${width}px`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 800 });
    await deploy(page, "next");
    const { cell } = await openGrid(page);
    // The cell's box once two reads in a row agree, so a late layout pass
    // doesn't count as the card moving it.
    let before = "";
    await expect
      .poll(async () => {
        const last = before;
        before = JSON.stringify(await box(cell));
        return before === last ? "settled" : `${last}, then ${before}`;
      })
      .toBe("settled");
    await windowReturn(page);
    await expect(notice(page)).toBeVisible();
    await animationsFinished(notice(page));
    await expect
      .poll(() =>
        notice(page).evaluate((card) => {
          const { x, y, width, height } = card.getBoundingClientRect();
          const top = document.elementFromPoint(x + width / 2, y + height / 2);
          return card.contains(top);
        }),
      )
      .toBe(true);
    await expect.poll(async () => JSON.stringify(await box(cell))).toBe(before);
    await expect(notice(page)).toHaveCSS("box-shadow", /rgba/);
  });

test("Reload and Dismiss take 44px targets", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 800 });
  await deploy(page, "next");
  await openGrid(page);
  await windowReturn(page);
  await animationsFinished(notice(page));
  for (const name of ["Reload", "Dismiss update notice"]) {
    const button = notice(page).getByRole("button", { name, exact: true });
    // Each edge of a 44px square centred on the button still lands on it.
    await expect
      .poll(
        () =>
          button.evaluate((control) => {
            const { x, y, width, height } = control.getBoundingClientRect();
            const [cx, cy] = [x + width / 2, y + height / 2];
            return [
              [cx, cy - 21.5],
              [cx, cy + 21.5],
              [cx - 21.5, cy],
              [cx + 21.5, cy],
            ].map(([px, py]) =>
              control.contains(document.elementFromPoint(px, py)),
            );
          }),
        { message: name },
      )
      .toEqual([true, true, true, true]);
  }
});

test("Dismiss hands focus to the grid", async ({ page }) => {
  await deploy(page, "next");
  const { cell } = await openGrid(page);
  await windowReturn(page);
  await notice(page)
    .getByRole("button", { name: "Dismiss update notice" })
    .click();
  await expect(notice(page)).toHaveCount(0);
  await expect
    .poll(() =>
      cell.evaluate((element) => element.contains(document.activeElement)),
    )
    .toBe(true);
});

test("a dismissed build stays hidden after a reload", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.clock.install();
  // Every build the card names, so a card shown and gone between two reads
  // still counts.
  await page.addInitScript(() => {
    const shown: string[] = [];
    Object.assign(window, { updateBuildsShown: shown });
    new MutationObserver(() => {
      const meta = document.querySelector(".update-meta")?.textContent;
      if (meta && shown.at(-1) !== meta) shown.push(meta);
    }).observe(document, {
      subtree: true,
      childList: true,
      characterData: true,
    });
  });
  await deploy(page, "next");
  await openGrid(page);
  await windowReturn(page);
  await notice(page)
    .getByRole("button", { name: "Dismiss update notice" })
    .click();
  await page.reload();
  await expect(page.locator('[data-item-id="peek"]')).toBeVisible();
  await windowReturn(page);
  // A later build shows once the check's 60s throttle passes; had the
  // dismissed build shown first, the log below would name it.
  await page.clock.fastForward(60_000);
  await deploy(page, "later");
  await windowReturn(page);
  await expect(notice(page).locator(".update-meta")).toContainText("later");
  await expect
    .poll(() =>
      page.evaluate(() =>
        (
          window as unknown as { updateBuildsShown: string[] }
        ).updateBuildsShown.map((meta) => meta.split(" · ")[1]),
      ),
    )
    .toEqual(["later"]);
});

test("a later build than a dismissed one says when it was deployed", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await deploy(page, "next");
  await openGrid(page);
  await windowReturn(page);
  await notice(page)
    .getByRole("button", { name: "Dismiss update notice" })
    .click();
  await deploy(page, "later", 5);
  await page.reload();
  await expect(page.locator('[data-item-id="peek"]')).toBeVisible();
  await windowReturn(page);
  await expect(notice(page).locator(".update-meta")).toHaveText(
    "deployed 5 min ago · later",
  );
});

test("the meta line reads at 4.5:1 in the light theme", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.emulateMedia({ colorScheme: "light" });
  await deploy(page, "next");
  await openGrid(page);
  await windowReturn(page);
  const meta = notice(page).locator(".update-meta");
  await expect(meta).toBeVisible();
  await animationsFinished(notice(page));
  await expect.poll(() => textContrast(meta)).toBeGreaterThanOrEqual(4.5);
});

// The card follows the Tag strip as it collapses and returns, sliding with it
// for a pointer and in place for a key (input-modality.ts).
for (const input of ["key", "pointer"] as const)
  test(`the card follows the Tag strip for a ${input}`, async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 500 });
    await deploy(page, "next");
    await openGrid(page);
    await windowReturn(page);
    await expect(notice(page)).toBeVisible();
    await animationsFinished(notice(page));
    if (input === "key") await page.keyboard.press("Shift");
    else await notice(page).locator(".update-copy").click();
    const hold = await animationTimeline(page);
    await hold(true);
    await page.locator(".grid-scroll").evaluate((element) => {
      element.scrollTop = 200;
    });
    await expect(page.locator(".tag-strip")).toHaveClass(
      /tag-strip--collapsed/,
    );
    await expect
      .poll(() => startedAnimations(notice(page)))
      .toEqual(
        input === "key" ? [] : ["transition:translate on .update-notice"],
      );
  });
