import { compactHeaderMaxWidth, phoneViewportMaxWidth } from "../src/viewport";
import {
  animationsFinished,
  animationTimeline,
  startedAnimations,
} from "./animations";
import { textContrast } from "./contrast";
import { openGrid } from "./grid-fixture";
import { activateStandalone, simulateSafeArea } from "./standalone";
import { expect, type Page, test } from "./test";
import { stubYouTube } from "./youtube-stub";

// The bottom notice stack (#138): the page loader, the Undo toast, the toast
// and the Signal hint, in slots from the bottom edge up.

test("the stack announces a toast from a polite region already in place", async ({
  page,
  context,
}) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await openGrid(page);
  const region = page.locator(".notice-stack-live[role=status]");
  await expect(region).toHaveCount(1);
  await expect(region).toHaveText("");
  await expect(page.locator(".link-toast")).toHaveCount(0);

  await page.keyboard.press("c");
  await expect(page.locator(".link-toast")).toHaveText("Link copied");
  await expect(region).toHaveText("Link copied");
});

test.describe("the stack moves only for touch and pointer", () => {
  test.use({ hasTouch: true, viewport: { width: 390, height: 844 } });

  test("a toast raised by a key appears in place", async ({
    page,
    context,
  }) => {
    await context.grantPermissions(["clipboard-read", "clipboard-write"]);
    await openGrid(page);
    const hold = await animationTimeline(page);
    await hold(true);
    await page.keyboard.press("c");
    await expect(page.locator(".link-toast")).toHaveText("Link copied");
    await expect
      .poll(() => startedAnimations(page.locator(".notice-stack")))
      .toEqual([]);
  });

  test("a toast raised from a tapped sheet row fades and rises in", async ({
    page,
    context,
  }) => {
    await context.grantPermissions(["clipboard-read", "clipboard-write"]);
    await openGrid(page);
    await page.keyboard.press("Shift+F10");
    const row = page
      .locator(".action-sheet-layer")
      .getByRole("button", { name: "Copy link", exact: true });
    await expect(row).toBeVisible();
    await animationsFinished(page.locator(".action-sheet-layer"), {
      subtree: true,
    });
    const hold = await animationTimeline(page);
    await hold(true);
    await row.tap();
    await expect(page.locator(".link-toast")).toHaveText("Link copied");
    await expect
      .poll(() => startedAnimations(page.locator(".notice-stack")))
      .toEqual([
        "transition:opacity on .notice-stack__member.notice-stack__member--toast",
        "transition:transform on .notice-stack__member.notice-stack__member--toast",
      ]);
  });

  test("a tapped toast dismissed by a key leaves in place", async ({
    page,
  }) => {
    await page.clock.install();
    await openGrid(page, "image", false, "M", { sendLabel: "Reading list" });
    await page.route("**/api/items/peek/send", (route) =>
      route.fulfill({ status: 409, json: { error: "no destination" } }),
    );
    // Frozen from here, so a timer can neither end the error nor finish
    // its exit: an exit that ran would stay listed.
    await page.clock.pauseAt((await page.evaluate(() => Date.now())) + 1_000);
    await page.keyboard.press("Shift+F10");
    const row = page
      .locator(".action-sheet-layer")
      .getByRole("button", { name: "Reading list", exact: true });
    await expect(row).toBeVisible();
    await row.tap();
    const toast = page.locator(".link-toast");
    await expect(toast).toContainText("Set up Send in Feeds & settings");
    await animationsFinished(page.locator(".notice-stack"), { subtree: true });
    const hold = await animationTimeline(page);
    await hold(true);
    await toast.getByRole("button", { name: "Dismiss" }).focus();
    await page.keyboard.press("Enter");
    await expect(toast).toHaveCount(0);
    await expect
      .poll(() => startedAnimations(page.locator(".notice-stack")))
      .toEqual([]);
  });
});

/** Answers the next poll with one new Item, so the "1 new" pill shows. */
async function arrive(page: Page) {
  await page.route("**/api/items?*", (route) =>
    route.fulfill({
      json: {
        items: [
          {
            item_id: "arrival",
            feed_id: "daily",
            feed_title: "Daily",
            url: "https://example.com/arrival",
            title: "A new arrival",
            summary: "Fetched after the grid loaded",
            published_ts: new Date().toISOString(),
            fetched_ts: new Date().toISOString(),
            has_body: false,
            extract_quality: 0.8,
            score: 0.5,
            size: "M",
            read: false,
            signal: 0,
            hearted: false,
          },
        ],
        next_cursor: null,
      },
    }),
  );
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await expect(page.getByRole("button", { name: "1 new" })).toBeVisible();
}

test.describe("the stack's members, the pill and the Dock never meet", () => {
  for (const width of [
    390,
    phoneViewportMaxWidth - 1,
    phoneViewportMaxWidth,
    compactHeaderMaxWidth - 1,
    compactHeaderMaxWidth,
    1280,
  ])
    for (const inset of [0, 34])
      test(`at ${width}px with a ${inset}px bottom inset`, async ({
        page,
        context,
      }) => {
        await context.grantPermissions(["clipboard-read", "clipboard-write"]);
        await page.setViewportSize({ width, height: 780 });
        await page.clock.install();
        await stubYouTube(page);
        await openGrid(page, "youtube");
        if (inset) {
          await simulateSafeArea(page, { bottom: inset });
          await activateStandalone(page);
        }
        await page.keyboard.press("i");
        await expect(page.locator(".video-stage iframe")).toHaveAttribute(
          "data-state",
          "1",
        );
        await page.keyboard.press("Escape");
        await expect(
          page.locator('.video-stage[data-mode="dock"]'),
        ).toBeVisible();
        await arrive(page);
        // Frozen from here, so no member's timer ends it mid-check.
        await page.clock.pauseAt(
          (await page.evaluate(() => Date.now())) + 1_000,
        );
        await page.locator('[data-item-id="peek"] .cell-main').focus();
        await page.keyboard.press("+");
        await expect(page.locator(".signal-hint")).toBeVisible();
        await page.keyboard.press("c");
        await expect(page.locator(".link-toast")).toHaveText("Link copied");
        await page
          .getByRole("button", { name: /Mark the rest read & clear/ })
          .click();
        await expect(page.locator(".finish-undo-toast")).toBeVisible();

        const surfaces = [
          ".notice-stack .signal-hint",
          ".link-toast",
          ".finish-undo-toast",
          ".new-items-pill",
          '.video-stage[data-mode="dock"]',
        ];
        await expect
          .poll(() =>
            page.evaluate(
              ({ surfaces, inset }) => {
                const boxes = surfaces.map((selector) => {
                  const found = document.querySelectorAll(selector);
                  if (found.length !== 1) return { selector, missing: true };
                  const rect = found[0].getBoundingClientRect();
                  return { selector, rect };
                });
                const problems: string[] = [];
                for (const box of boxes) {
                  if (!("rect" in box) || !box.rect?.width) {
                    problems.push(`${box.selector} is not laid out`);
                    continue;
                  }
                  if (box.rect.bottom > innerHeight - inset)
                    problems.push(`${box.selector} ends under the inset`);
                }
                for (const [i, a] of boxes.entries())
                  for (const b of boxes.slice(i + 1)) {
                    if (!("rect" in a && "rect" in b) || !a.rect || !b.rect)
                      continue;
                    if (
                      a.rect.left < b.rect.right &&
                      b.rect.left < a.rect.right &&
                      a.rect.top < b.rect.bottom &&
                      b.rect.top < a.rect.bottom
                    )
                      problems.push(`${a.selector} meets ${b.selector}`);
                  }
                return problems;
              },
              { surfaces, inset },
            ),
          )
          .toEqual([]);
      });
});

test("the Undo toast drains under reduced motion and shows u on desktop", async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.setViewportSize({ width: phoneViewportMaxWidth, height: 780 });
  await openGrid(page);
  await page
    .getByRole("button", { name: /Mark the rest read & clear/ })
    .click();
  const toast = page.locator(".finish-undo-toast");
  const undo = toast.getByRole("button", { name: "Undo", exact: true });
  await expect(undo).toBeVisible();
  await expect(undo.locator("kbd")).toHaveText("u");
  await expect(undo.locator("kbd")).toBeVisible();
  await expect
    .poll(() => startedAnimations(toast, { durations: true }))
    .toEqual(["finish-undo-drain on .finish-undo-toast__progress for 8000ms"]);

  await page.setViewportSize({
    width: phoneViewportMaxWidth - 1,
    height: 780,
  });
  await expect(undo.locator("kbd")).toBeHidden();
});

test.describe("desktop's Signal hint floats in the stack (#140)", () => {
  test.use({ viewport: { width: 1280, height: 780 } });

  test("+ with no Signals yet shows the hint without moving the first cell", async ({
    page,
  }) => {
    await openGrid(page);
    const cell = page.locator('[data-item-id="peek"]');
    // Settled first, so only the hint could move it.
    let before: Awaited<ReturnType<typeof cell.boundingBox>> = null;
    await expect
      .poll(async () => {
        const last = JSON.stringify(before);
        before = await cell.boundingBox();
        const read = JSON.stringify(before);
        return before !== null && read === last
          ? "settled"
          : `${last}, then ${read}`;
      })
      .toBe("settled");
    await cell.locator(".cell-main").focus();
    await page.keyboard.press("+");
    await expect(page.locator(".notice-stack .signal-hint")).toHaveText(
      /Boosted\. Sizes change from tomorrow\./,
    );
    await expect.poll(() => cell.boundingBox()).toEqual(before);
  });

  test("the hint is gone after 6s", async ({ page }) => {
    await page.clock.install();
    await openGrid(page);
    // Frozen from here, so only runFor moves the hint's 6s, however long
    // the page takes to show it under load.
    await page.clock.pauseAt((await page.evaluate(() => Date.now())) + 1_000);
    await page.locator('[data-item-id="peek"] .cell-main').focus();
    await page.keyboard.press("+");
    const hint = page.locator(".signal-hint");
    await expect(hint).toBeVisible();
    await page.clock.runFor(5_900);
    await expect(hint).toBeVisible();
    await page.clock.runFor(400);
    await expect(hint).toHaveCount(0);
  });

  test("its Undo reads at 4.5:1 in the light theme", async ({ page }) => {
    await page.emulateMedia({ colorScheme: "light" });
    await openGrid(page);
    await page.locator('[data-item-id="peek"] .cell-main').focus();
    await page.keyboard.press("+");
    const undo = page
      .locator(".signal-hint")
      .getByRole("button", { name: "Undo", exact: true });
    await expect(undo).toBeVisible();
    await expect.poll(() => textContrast(undo)).toBeGreaterThanOrEqual(4.5);
  });
});
