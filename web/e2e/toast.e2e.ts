import { openGrid } from "./grid-fixture";
import { expect, type Page, test } from "./test";

// Toasts (#139): errors wait to be read and can be acted on, and a Send shows
// it is working until its result replaces it.

/** Answers the Item's Send with `respond`, once the test releases it. */
async function stubSend(
  page: Page,
  respond: { status: number; json: unknown },
) {
  let release!: () => void;
  const released = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route("**/api/items/peek/send", async (route) => {
    await released;
    await route.fulfill(respond);
  });
  return release;
}

test("a Send shows Sending at once, and its result replaces it in place", async ({
  page,
}) => {
  await openGrid(page, "image", false, "M", { sendLabel: "Reading list" });
  const release = await stubSend(page, {
    status: 200,
    json: { outcome: "sent", status: 202 },
  });

  await page.keyboard.press("s");
  const toast = page.locator(".link-toast");
  await expect(toast).toHaveText("Sending");
  const member = page.locator(".notice-stack__member--toast");
  await member.evaluate((element) => {
    element.dataset.probe = "sending";
  });

  release();
  await expect(toast).toHaveText("Sent");
  await expect(member).toHaveAttribute("data-probe", "sending");
  await expect(member).not.toHaveAttribute("data-leaving");
});

/** Answers the Item's Send with a 409, as when no Destination is set. */
async function stubNoDestination(page: Page) {
  const release = await stubSend(page, {
    status: 409,
    json: { error: "no destination" },
  });
  release();
}

test("a Send error stays 6s and pauses while hovered", async ({ page }) => {
  await page.clock.install();
  await openGrid(page, "image", false, "M", { sendLabel: "Reading list" });
  await stubNoDestination(page);
  await page.clock.pauseAt((await page.evaluate(() => Date.now())) + 1_000);

  await page.keyboard.press("s");
  const toast = page.locator(".link-toast");
  await expect(toast).toContainText("Set up Send in Feeds & settings");
  await page.clock.runFor(5_000);
  await expect(toast).toContainText("Set up Send in Feeds & settings");

  await toast.hover();
  await page.clock.runFor(2_000);
  await expect(toast).toContainText("Set up Send in Feeds & settings");

  // Its last second runs on once the pointer leaves.
  await page.mouse.move(0, 0);
  await page.clock.runFor(1_400);
  await expect(toast).toHaveCount(0);
});

test("a Send error pauses while focus is in it", async ({ page }) => {
  await page.clock.install();
  await openGrid(page, "image", false, "M", { sendLabel: "Reading list" });
  await stubNoDestination(page);
  await page.clock.pauseAt((await page.evaluate(() => Date.now())) + 1_000);

  await page.keyboard.press("s");
  const toast = page.locator(".link-toast");
  await expect(toast).toContainText("Set up Send in Feeds & settings");
  await page.clock.runFor(5_000);
  const dismiss = toast.getByRole("button", { name: "Dismiss" });
  await dismiss.focus();
  await page.clock.runFor(2_000);
  await expect(toast).toContainText("Set up Send in Feeds & settings");

  // Its last second runs on once focus leaves it.
  await dismiss.blur();
  await page.clock.runFor(1_400);
  await expect(toast).toHaveCount(0);
});

test("a Send error closes on its ×", async ({ page }) => {
  await openGrid(page, "image", false, "M", { sendLabel: "Reading list" });
  await stubNoDestination(page);
  await page.keyboard.press("s");
  const toast = page.locator(".link-toast");
  await expect(toast).toContainText("Set up Send in Feeds & settings");
  await toast.getByRole("button", { name: "Dismiss" }).click();
  await expect(toast).toHaveCount(0);
});

test("a success toast still leaves on its own", async ({ page, context }) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await page.clock.install();
  await openGrid(page);
  await page.clock.pauseAt((await page.evaluate(() => Date.now())) + 1_000);
  await page.keyboard.press("c");
  const toast = page.locator(".link-toast");
  await expect(toast).toHaveText("Link copied");
  await expect(toast.getByRole("button")).toHaveCount(0);
  await page.clock.runFor(2_500);
  await expect(toast).toHaveCount(0);
});

test("the 409 error opens Feeds & settings", async ({ page }) => {
  await openGrid(page, "image", false, "M", { sendLabel: "Reading list" });
  await stubNoDestination(page);
  await page.keyboard.press("s");
  await page
    .locator(".link-toast")
    .getByRole("button", { name: "Open", exact: true })
    .click();
  await expect(page.locator(".feeds-header")).toBeVisible();
});

test.describe("at 320px", () => {
  test.use({ viewport: { width: 320, height: 568 } });

  test("the longest Send error fits its toast", async ({ page }) => {
    await openGrid(page, "image", false, "M", { sendLabel: "Reading list" });
    const release = await stubSend(page, {
      status: 200,
      json: { outcome: "failed", reason: "blocked address" },
    });
    release();
    await page.keyboard.press("s");
    const toast = page.locator(".link-toast");
    await expect(toast).toContainText(
      "Couldn't reach the Destination: blocked address",
    );
    // It grows rather than squeezing a second line into one line's box: the
    // message fits, and keeps clear of the toast's edges as one line does.
    await expect
      .poll(() =>
        toast.evaluate((element) => {
          const text = element.querySelector(":scope > span");
          if (!text) return "no message";
          const box = element.getBoundingClientRect();
          const range = document.createRange();
          range.selectNodeContents(text);
          const lines = range.getBoundingClientRect();
          return {
            fits: element.scrollHeight <= element.clientHeight,
            clear: lines.top - box.top >= 6 && box.bottom - lines.bottom >= 6,
          };
        }),
      )
      .toEqual({ fits: true, clear: true });
  });
});
