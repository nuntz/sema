import { openGrid } from "./grid-fixture";
import { openReader } from "./reader";
import { expect, type Locator, type Page, test } from "./test";
import { stubYouTube } from "./youtube-stub";

const offlineCopy = "Offline: the video can't load";

type Surface = "Docked" | "video Peek" | "reader's player";
type Input = { width: number; touch: boolean };

/** Start the Item's video playing on `surface`, by key or by touch, and
 * return its player. */
async function playOn(
  page: Page,
  cell: Locator,
  surface: Surface,
  { touch }: Input,
) {
  if (surface === "reader's player") {
    if (touch) {
      await cell.locator(".cell-main").tap();
      await openReader(page)
        .getByRole("button", { name: "Play", exact: true })
        .tap();
    } else {
      await page.keyboard.press("Enter");
      await expect(openReader(page)).toBeVisible();
      await page.keyboard.press("i");
    }
    const player = openReader(page).locator(".video-embed iframe");
    await expect(player).toHaveAttribute("data-state", "1");
    return player;
  }
  if (touch)
    await cell.getByRole("button", { name: "Play Image article" }).tap();
  else await page.keyboard.press("i");
  const player = page.locator(".video-stage iframe");
  await expect(player).toHaveAttribute("data-state", "1");
  if (surface === "Docked") {
    if (touch) await page.getByRole("button", { name: "Close Peek" }).tap();
    else await page.keyboard.press("Escape");
    await expect(page.locator('.video-stage[data-mode="dock"]')).toBeVisible();
  }
  return player;
}

/** How far the player has moved on since `from`, or -1 once `original` is no
 * longer the iframe in its place. */
const advancedSince = (player: Locator, original: unknown, from: number) =>
  player.evaluate(
    (iframe, [previous, from]) =>
      iframe === previous ? Number(iframe.dataset.seconds) - Number(from) : -1,
    [original, from] as const,
  );

// A drop while a video plays leaves its player alone: YouTube's own player
// shows its buffering or error, and the position carries on once back (#213).
for (const input of [
  { width: 1280, touch: false },
  { width: 390, touch: true },
] satisfies Input[]) {
  test.describe(`at ${input.width}px by ${input.touch ? "touch" : "key"}`, () => {
    test.use({
      viewport: { width: input.width, height: 844 },
      hasTouch: input.touch,
    });
    for (const surface of [
      "Docked",
      "video Peek",
      "reader's player",
    ] satisfies Surface[])
      test(`a playing ${surface} keeps its player through 5s offline`, async ({
        page,
        context,
      }) => {
        await stubYouTube(page, { advancing: true });
        const { cell } = await openGrid(page, "youtube");
        const player = await playOn(page, cell, surface, input);
        const original = await player.elementHandle();
        const start = Number(await player.getAttribute("data-seconds"));
        await context.setOffline(true);
        // The stub plays in real time, so 5s of playback is 5s offline.
        await expect
          .poll(() => advancedSince(player, original, start), {
            timeout: 10_000,
          })
          .toBeGreaterThanOrEqual(5);
        await expect(page.getByText(offlineCopy)).toHaveCount(0);
        await context.setOffline(false);
        const back = Number(await player.getAttribute("data-seconds"));
        await expect
          .poll(() => advancedSince(player, original, back))
          .toBeGreaterThan(0);
        await expect(page.getByText(offlineCopy)).toHaveCount(0);
      });
  });
}

// Before YouTube answers there is no player to ride out the drop, so the
// failure still says why the video can't play.
test("going offline before the player is ready still fails as offline", async ({
  page,
  context,
}) => {
  await page.setViewportSize({ width: 1280, height: 844 });
  // A player that never answers stays short of ready.
  await stubYouTube(page, { failure: "timeout" });
  await openGrid(page, "youtube");
  await page.keyboard.press("i");
  await expect(page.locator(".video-stage iframe")).toHaveCount(1);
  await context.setOffline(true);
  const status = page.getByRole("status").filter({ hasText: offlineCopy });
  await expect(status).toHaveText(`${offlineCopy}Open on YouTube`);
  await expect(page.locator(".video-stage iframe")).toHaveCount(0);
});
