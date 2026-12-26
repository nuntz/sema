import { animationsFinished } from "./animations";
import { openGrid } from "./grid-fixture";
import { expect, type Locator, type Page, test } from "./test";
import { landscapePhone } from "./touch";
import { stubYouTube } from "./youtube-stub";

// What the Peek and the Dock do is spoken, and a toast reaches the user over
// a Peek (#218).

const polite = (page: Page) => page.locator(".notice-stack-live[role=status]");
const player = (page: Page) => page.locator(".video-stage iframe");

/** Whether `locator` sits in no inert subtree, so assistive tech reaches it. */
const live = (locator: Locator) =>
  locator.evaluate((element) => !element.closest("[inert]"));

/** Whether a point at the middle of `locator` hits it rather than what
 * covers it. A toast passes pointers through, so the probe makes it hittable
 * for the one reading. */
const drawnOnTop = (locator: Locator) =>
  locator.evaluate((element: HTMLElement) => {
    const box = element.getBoundingClientRect();
    const events = element.style.pointerEvents;
    element.style.pointerEvents = "auto";
    const hit = document.elementFromPoint(
      box.left + box.width / 2,
      box.top + box.height / 2,
    );
    element.style.pointerEvents = events;
    return !!hit && element.contains(hit);
  });

test("an image that fails to load is announced as a status", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 844 });
  await page.route("**/media/e2e/missing/**", (route) =>
    route.fulfill({ status: 404, body: "" }),
  );
  const { cell } = await openGrid(page, "image", false, "M", {
    lead: { media_url: "/media/e2e/missing/lead.jpg" },
  });
  await expect(cell).toHaveClass(/media-failed/);
  await page.keyboard.press("i");
  const failure = page.locator(".lb-failure");
  await expect(failure).toContainText("Image could not be loaded.");
  await expect(failure).toHaveRole("status");
});

test("desktop zoom speaks through the counter, as the phone's does", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 844 });
  await openGrid(page);
  await page.keyboard.press("i");
  const counter = page.locator(".lb-counter");
  await expect(counter).toHaveText("1 / 3");
  await expect(counter).toHaveAttribute("aria-live", "polite");
  await page.keyboard.press("z");
  await expect(page.locator(".lb-ratio")).toHaveText("1:1");
  await expect(counter).toHaveText("1 / 3 · 1:1");
  await page.keyboard.press("z");
  await expect(counter).toHaveText("1 / 3");
});

// A single image has no counter, so its zoom speaks from a polite region of
// its own, in the counter's words (#218).
for (const width of [1280, 390])
  test(`at ${width}px a single image's zoom is spoken`, async ({ page }) => {
    await page.setViewportSize({ width, height: 844 });
    await openGrid(page, "body", false, "M", {
      body: '<p>Article body</p><img src="/media/e2e/lightbox-images/2.svg" width="1600" height="1000" alt="Only">',
    });
    await page.keyboard.press("i");
    await expect(page.locator(".lb-overlay")).toBeVisible();
    await expect(page.locator(".lb-counter")).toHaveCount(0);
    const spoken = page.locator('.lb-overlay [aria-live="polite"]');
    await expect(spoken).toHaveCount(1);
    await expect(spoken).toHaveText("");
    await page.keyboard.press("z");
    await expect(page.locator(".lb-ratio")).toBeVisible();
    const ratio = await page.locator(".lb-ratio").textContent();
    expect(ratio).toMatch(width === 1280 ? /^1:1$/ : /^\d+\.\d×$/);
    await expect(spoken).toHaveText(ratio ?? "");
    await page.keyboard.press("z");
    await expect(page.locator(".lb-ratio")).toHaveCount(0);
    await expect(spoken).toHaveText("");
  });

test.describe("Docking is spoken", () => {
  test("by key at 1280px", async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 844 });
    await stubYouTube(page);
    await openGrid(page, "youtube");
    await page.keyboard.press("i");
    await expect(player(page)).toHaveAttribute("data-state", "1");
    await expect(player(page)).toHaveAttribute("title", "Image article");
    await expect(polite(page)).toHaveText("");
    await page.keyboard.press("Escape");
    await expect(page.locator('.video-stage[data-mode="dock"]')).toBeVisible();
    await expect(polite(page)).toHaveText("Docked: Image article");
    // Expand and Close say nothing more: focus moving tells the user.
    await page.keyboard.press("d");
    await expect(page.locator(".video-peek")).toBeVisible();
    await expect(polite(page)).toHaveText("Docked: Image article");
  });

  test.describe("by touch at 390px", () => {
    test.use({ viewport: { width: 390, height: 844 }, hasTouch: true });

    test("a tapped Close", async ({ page }) => {
      await stubYouTube(page);
      const { cell } = await openGrid(page, "youtube");
      await cell.getByRole("button", { name: "Play Image article" }).tap();
      await expect(player(page)).toHaveAttribute("data-state", "1");
      await page.getByRole("button", { name: "Close Peek" }).tap();
      await expect(
        page.locator('.video-stage[data-mode="dock"]'),
      ).toBeVisible();
      await expect(polite(page)).toHaveText("Docked: Image article");
    });
  });
});

/** Holds the Item's Send until the test releases it. */
async function heldSend(page: Page) {
  let release!: () => void;
  const released = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route("**/api/items/peek/send", async (route) => {
    await released;
    await route.fulfill({
      status: 200,
      json: { outcome: "sent", status: 202 },
    });
  });
  return release;
}

for (const width of [1280, 390])
  test(`a toast raised over an image Peek is spoken and drawn above it at ${width}px`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 844 });
    await openGrid(page, "image", false, "M", { sendLabel: "Reading list" });
    const release = await heldSend(page);
    await page.keyboard.press("s");
    const toast = page.locator(".link-toast");
    await expect(toast).toHaveText("Sending");
    await page.keyboard.press("i");
    await expect(page.locator(".lb-overlay")).toBeVisible();
    await animationsFinished(page.locator(".lb-frame"));

    release();
    await expect(toast).toHaveText("Sent");
    await expect(polite(page)).toHaveText("Sent");
    await expect.poll(() => live(polite(page))).toBe(true);
    await expect.poll(() => live(toast)).toBe(true);
    await animationsFinished(page.locator(".notice-stack"), { subtree: true });
    await expect.poll(() => drawnOnTop(toast)).toBe(true);
  });

test("a toast raised over a video Peek is spoken and drawn above it", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 844 });
  await stubYouTube(page);
  await openGrid(page, "youtube", false, "M", { sendLabel: "Reading list" });
  const release = await heldSend(page);
  await page.keyboard.press("s");
  const toast = page.locator(".link-toast");
  await expect(toast).toHaveText("Sending");
  await page.keyboard.press("i");
  await expect(page.locator(".video-peek")).toBeVisible();

  release();
  await expect(toast).toHaveText("Sent");
  await expect(polite(page)).toHaveText("Sent");
  await expect.poll(() => live(polite(page))).toBe(true);
  await expect.poll(() => live(toast)).toBe(true);
  await animationsFinished(page.locator(".notice-stack"), { subtree: true });
  await expect.poll(() => drawnOnTop(toast)).toBe(true);
});

for (const viewport of [{ width: 390, height: 844 }, landscapePhone])
  test.describe(`under touch at ${viewport.width}×${viewport.height}`, () => {
    test.use({ viewport, hasTouch: true });

    test("Open on YouTube takes a 44px target", async ({ page }) => {
      await stubYouTube(page, { failure: "refused" });
      const { cell } = await openGrid(page, "youtube");
      await cell.getByRole("button", { name: "Play Image article" }).tap();
      const link = page.getByRole("link", { name: "Open on YouTube" });
      await expect(link).toBeVisible();
      await expect
        .poll(async () => (await link.boundingBox())?.height)
        .toBeGreaterThanOrEqual(44);
    });
  });

// The page behind a modal Peek stays inert as it changes: a banner that
// mounts while the Peek is open, as a failed request's, is out of reach too
// (#218).
for (const kind of ["image", "youtube"] as const)
  test(`an error banner raised over ${kind === "image" ? "an image" : "a video"} Peek is inert`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 844 });
    if (kind === "youtube") await stubYouTube(page);
    await openGrid(page, kind);
    let release!: () => void;
    const released = new Promise<void>((resolve) => {
      release = resolve;
    });
    await page.route("**/api/items/peek/signal", async (route) => {
      await released;
      await route.fulfill({ status: 500, json: { error: "Signal failed" } });
    });
    await page.keyboard.press("+");
    await page.keyboard.press("i");
    await expect(
      page.locator(kind === "image" ? ".lb-overlay" : ".video-peek"),
    ).toBeVisible();

    release();
    const banner = page.locator(".error-banner");
    await expect(banner).toBeVisible();
    await expect.poll(() => live(banner)).toBe(false);
  });

// What the page mounts behind a Peek goes inert, except a region that stays
// live: a notice stack mounted while the Peek is open, as one remounted with
// the view, still shows its toasts and speaks them (#218).
for (const kind of ["image", "youtube"] as const)
  test(`a notice region mounted while ${kind === "image" ? "an image" : "a video"} Peek is open stays live`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 844 });
    if (kind === "youtube") await stubYouTube(page);
    await openGrid(page, kind);
    await page.keyboard.press("i");
    await expect(
      page.locator(kind === "image" ? ".lb-overlay" : ".video-peek"),
    ).toBeVisible();
    await page.locator(".notice-stack").evaluate((stack) => {
      const region = document.createElement("div");
      region.className = "e2e-mounted-region";
      region.dataset.staysLive = "";
      const holder = document.createElement("div");
      holder.className = "e2e-mounted-holder";
      const inner = region.cloneNode() as HTMLElement;
      inner.className = "e2e-mounted-inner";
      holder.append(inner, document.createElement("p"));
      stack.parentElement?.append(region, holder);
    });
    await expect
      .poll(() => live(page.locator(".e2e-mounted-region")))
      .toBe(true);
    await expect
      .poll(() => live(page.locator(".e2e-mounted-inner")))
      .toBe(true);
    await expect
      .poll(() => live(page.locator(".e2e-mounted-holder > p")))
      .toBe(false);
  });

// A Flip hands the Peek's place to the reader: the reader it mounts is
// never left inert, and it takes the keys (#218).
for (const kind of ["image", "youtube"] as const)
  test(`a Flip from ${kind === "image" ? "an image" : "a video"} Peek leaves the reader live and focused`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 844 });
    if (kind === "youtube") await stubYouTube(page);
    await openGrid(page, kind);
    await page.keyboard.press("i");
    await expect(
      page.locator(kind === "image" ? ".lb-overlay" : ".video-peek"),
    ).toBeVisible();
    await page.keyboard.press("o");
    await expect(page.locator(".video-stage, .lb-overlay")).toHaveCount(0);
    const scroll = page.locator(".reader-scroll");
    await expect(scroll).toBeFocused();
    await expect.poll(() => live(page.locator(".reader"))).toBe(true);
    await expect
      .poll(() => live(page.locator(".app-shell, main").first()))
      .toBe(true);
  });
