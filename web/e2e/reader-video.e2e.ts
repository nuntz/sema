import type { VideoFailure } from "../src/youtube-player";
import { animationsFinished } from "./animations";
import { openReader } from "./reader";
import { expect, type Page, test } from "./test";
import { logPlayerStates, stubYouTube } from "./youtube-stub";

for (const width of [390, 1280]) {
  test(`reader Play and chapters seek in place at ${width}px`, async ({
    page,
  }) => {
    await stubYouTube(page);
    await page.setViewportSize({ width, height: 900 });
    await page.goto("/e2e/header-fixture.html?view=reader&media=video");
    await expect(page.locator("iframe")).toHaveCount(0);
    expect(await page.locator('script[src*="youtube"]').count()).toBe(0);
    await page.getByRole("link", { name: "1:30", exact: true }).click();
    const player = page.locator(".video-embed iframe");
    await expect(player).toHaveAttribute("data-seconds", "90");
    await expect(page.locator("body")).toHaveAttribute("data-plays", "1");
    await expect(page.locator(".video-provider-strip")).toContainText("Open");
    await page.getByRole("link", { name: "3:45", exact: true }).click();
    await expect(player).toHaveAttribute("data-seconds", "225");
    await expect(player).toHaveCount(1);
    expect(page.context().pages()).toHaveLength(1);
    await page.screenshot({ path: `/tmp/sema-reader-video-${width}.png` });
    await page.keyboard.press("n");
    await expect(page.locator("iframe")).toHaveCount(0);
    await expect(
      page.getByRole("button", { name: "Play", exact: true }),
    ).toBeVisible();
  });
}

test("a phone Video Item byline truncates only the feed name", async ({
  page,
}) => {
  await stubYouTube(page);
  await page.setViewportSize({ width: 390, height: 900 });
  await page.goto("/e2e/header-fixture.html?view=reader&media=video");
  const line = page.locator(".video-channel-line");
  await line.locator("strong").evaluate((name) => {
    name.textContent = "top scoring links : multi with a long feed name";
  });
  const date = line.locator("> span:last-child");
  await expect(date).toHaveText(/^· \w{3} \d{1,2}, \d{4}$/);
  const clipped = (selector: string) =>
    line
      .locator(selector)
      .evaluate((element) => element.scrollWidth > element.clientWidth);
  expect(await clipped("> span:last-child")).toBe(false);
  expect(await clipped("strong")).toBe(true);
});

test("Reddit YouTube link replaces destination card and leaves description unparsed", async ({
  page,
}) => {
  await stubYouTube(page);
  await page.goto(
    "/e2e/header-fixture.html?view=reader&media=video&reddit=link",
  );
  await expect(page.locator(".video-media-card")).toHaveCount(1);
  await expect(page.locator(".reddit-media-card")).toHaveCount(0);
  await expect(page.locator(".video-description")).toHaveCount(0);
  await page.getByRole("button", { name: "Play", exact: true }).click();
  await expect(page.locator(".video-embed iframe")).toHaveCount(1);
  await expect(page.locator("body")).toHaveAttribute("data-plays", "1");
});

test("reader dwell continues after iframe blur and pauses on player pause", async ({
  page,
}) => {
  await stubYouTube(page, { controls: true });
  await page.clock.install();
  await page.goto("/e2e/header-fixture.html?view=reader&media=video");
  await page.keyboard.press("i");
  await expect(page.locator("iframe")).toHaveAttribute("data-state", "1");
  // The Pause click below lands in the player's cross-origin iframe, so
  // Playwright's stability check can't see the reader sliding the iframe in;
  // a press aimed mid-slide can miss it and still count as a click (#70).
  await animationsFinished(openReader(page));
  await page.evaluate(() => window.dispatchEvent(new Event("blur")));
  await page.clock.runFor(31_000);
  const elapsed = Number(await page.locator("body").getAttribute("data-dwell"));
  expect(elapsed).toBeGreaterThanOrEqual(30_000);
  await page
    .frameLocator("iframe")
    .getByRole("button", { name: "Pause", exact: true })
    .click();
  await expect(page.locator("iframe")).toHaveAttribute("data-state", "2");
  const paused = await page.locator("body").getAttribute("data-dwell");
  await page.clock.runFor(10_000);
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await page.clock.runFor(10_000);
  await page.keyboard.press("n");
  expect(await page.locator("body").getAttribute("data-dwell")).toBe(paused);
});

test("Escape closes the reader after using the player's own controls", async ({
  page,
}) => {
  await stubYouTube(page, { controls: true });
  await page.goto(
    "/e2e/header-fixture.html?view=reader&media=video&lightbox=1",
  );
  await page.keyboard.press("i");
  const player = page.locator(".video-embed iframe");
  await expect(player).toHaveAttribute("data-state", "1");
  await player
    .contentFrame()
    .getByRole("button", { name: "Mute", exact: true })
    .click();
  await expect
    .poll(() =>
      page.evaluate(() => document.activeElement?.tagName === "IFRAME"),
    )
    .toBe(false);
  await page.keyboard.press("Escape");
  await expect(page.locator(".reader")).toHaveCount(0);
});

test("Tab moves past the reader player instead of looping back into it", async ({
  page,
}) => {
  await stubYouTube(page, { controls: true });
  await page.goto("/e2e/header-fixture.html?view=reader&media=video");
  await page.keyboard.press("i");
  const player = page.locator(".video-embed iframe");
  await expect(player).toHaveAttribute("data-state", "1");
  await player
    .contentFrame()
    .getByRole("button", { name: "Mute", exact: true })
    .click();
  await expect(page.locator(".reader-scroll")).toBeFocused();
  const visited: string[] = [];
  for (let step = 0; step < 8; step++) {
    await page.keyboard.press("Tab");
    visited.push(
      await page.evaluate(
        () =>
          `${document.activeElement?.tagName}.${document.activeElement?.className}`,
      ),
    );
  }
  expect(visited.filter((name) => name.startsWith("IFRAME"))).toEqual([]);
  expect(visited.some((name) => name.includes("video-provider-strip"))).toBe(
    true,
  );
});

test("failed embed loading shows Open without restoring the Poster", async ({
  page,
}) => {
  await stubYouTube(page, { failure: "refused" });
  await page.goto("/e2e/header-fixture.html?view=reader&media=video");
  await page.getByRole("button", { name: "Play", exact: true }).click();
  await expect(page.locator(".video-failure")).toContainText(
    "Plays on YouTube only",
  );
  await expect(page.locator(".video-media-band")).toHaveCount(0);
  await expect(page.locator("body")).toHaveAttribute("data-plays", "1");
});

// Each failure says why the video can't play, with the same way out (#132).
for (const failure of ["refused", "offline", "timeout"] as const) {
  test(`a video that can't play says why: ${failure}`, async ({
    page,
    context,
  }) => {
    await stubYouTube(page, {
      failure: failure === "offline" ? undefined : failure,
    });
    if (failure === "timeout") await page.clock.install();
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("/e2e/header-fixture.html?view=reader&media=video");
    if (failure === "offline") await context.setOffline(true);
    await page.getByRole("button", { name: "Play", exact: true }).click();
    if (failure === "timeout") {
      await expect(page.locator(".video-embed iframe")).toHaveCount(1);
      await page.clock.runFor(15_000);
    }
    const message = {
      refused: "Plays on YouTube only",
      offline: "Offline: the video can't load",
      timeout: "YouTube didn't respond",
    }[failure];
    const status = page.getByRole("status").filter({ hasText: message });
    await expect(status).toHaveText(`${message}Open on YouTube`);
    await expect(
      status.getByRole("link", { name: "Open on YouTube", exact: true }),
    ).toHaveAttribute("href", "https://www.youtube.com/watch?v=dQw4w9WgXcQ");
  });
}

const extractedVideo = (id: string, title: string) =>
  `<a class="media-card" href="https://www.youtube.com/watch?v=${id}" title="${title}" target="_blank"><span class="media-card-thumbnail"><img src="/media/e2e/reader-media/0.svg" alt="" loading="lazy"><span class="video-card-play" aria-hidden="true"></span></span><span class="video-provider-strip"><b>YOUTUBE</b><i></i><span>www.youtube.com/watch?v=${id}</span><strong>Watch<span class="media-card-open"></span></strong></span></a>`;

async function openArticleWithVideos(
  page: Page,
  failure?: Exclude<VideoFailure, "offline">,
) {
  await stubYouTube(page, { failure, controls: true });
  await page.route("**/e2e/reader-body.html", (route) =>
    route.fulfill({
      contentType: "text/html",
      body: `<p>ArtStation project introduction.</p>${extractedVideo("dQw4w9WgXcQ", "Project breakdown")}<p>Work in progress.</p>${extractedVideo("abcdefghijk", "Second video")}<p>Project credits.</p><a href="https://youtu.be/dQw4w9WgXcQ">Ordinary YouTube link</a><a class="media-card" href="https://vimeo.com/1234">Vimeo video</a>`,
    }),
  );
  await page.goto(
    "/e2e/header-fixture.html?view=reader&media=article&lightbox=1",
  );
  await expect(page.locator(".reader-video")).toHaveCount(2);
}

for (const width of [390, 1280]) {
  test(`article YouTube cards Play in reader at ${width}px`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 900 });
    await openArticleWithVideos(page);
    await expect(page.locator("iframe")).toHaveCount(0);
    await expect(page.locator(".reader-video .lb-hover-pill")).toHaveCount(0);
    await expect(page.locator(".article-body")).toContainText(
      "Project credits.",
    );
    await expect(
      page.getByRole("link", { name: "Ordinary YouTube link" }),
    ).toHaveAttribute("href", "https://youtu.be/dQw4w9WgXcQ");
    await expect(page.getByRole("link", { name: "Vimeo video" })).toHaveClass(
      "media-card",
    );
    const poster = page.getByRole("button", {
      name: "Play Project breakdown",
      exact: true,
    });
    if (width === 1280) {
      await poster.focus();
      await page.keyboard.press("Enter");
    } else await poster.click();
    const player = page.locator(".reader-video iframe");
    await expect(player).toHaveAttribute("data-video-id", "dQw4w9WgXcQ");
    await expect(page.locator("body")).toHaveAttribute("data-plays", "1");
    await expect(
      page.locator(".reader-video .video-provider-strip").first(),
    ).toContainText("Open");
    expect(page.context().pages()).toHaveLength(1);
    const originalPlayer = await player.elementHandle();
    await page.keyboard.press(".");
    await expect
      .poll(() =>
        player.evaluate(
          (element, previous) => element === previous,
          originalPlayer,
        ),
      )
      .toBe(true);
    await page.screenshot({ path: `/tmp/sema-inline-video-${width}.png` });
    await page.keyboard.press("n");
    await expect(page.locator("iframe")).toHaveCount(0);
    await expect(
      page.getByRole("button", { name: "Play Project breakdown", exact: true }),
    ).toBeVisible();
  });
}

test("article videos share reader dwell while any video keeps playing", async ({
  page,
}) => {
  await page.clock.install();
  await openArticleWithVideos(page);
  await page
    .getByRole("button", { name: "Play Project breakdown", exact: true })
    .click();
  await page
    .getByRole("button", { name: "Play Second video", exact: true })
    .click();
  const players = page.locator(".reader-video iframe");
  await expect(players).toHaveCount(2);
  await expect(players.last()).toHaveAttribute("data-state", "1");
  await expect(page.locator("body")).toHaveAttribute("data-plays", "2");
  await players
    .first()
    .contentFrame()
    .getByRole("button", { name: "Pause", exact: true })
    .click();
  await expect(players.first()).toHaveAttribute("data-state", "2");
  await page.evaluate(() => window.dispatchEvent(new Event("blur")));
  await page.clock.runFor(31_000);
  expect(
    Number(await page.locator("body").getAttribute("data-dwell")),
  ).toBeGreaterThanOrEqual(30_000);
  await players
    .last()
    .contentFrame()
    .getByRole("button", { name: "Pause", exact: true })
    .click();
  await expect(players.last()).toHaveAttribute("data-state", "2");
  const paused = await page.locator("body").getAttribute("data-dwell");
  await page.clock.runFor(10_000);
  await page.locator(".article-body p").first().click();
  await page.keyboard.press("Escape");
  await expect(page.locator(".reader")).toHaveCount(0);
  expect(await page.locator("body").getAttribute("data-dwell")).toBe(paused);
});

test("article video failures retain Open without navigating away", async ({
  page,
}) => {
  await openArticleWithVideos(page, "refused");
  await page
    .getByRole("button", { name: "Play Project breakdown", exact: true })
    .click();
  await expect(page.locator(".reader-video .video-failure")).toContainText(
    "Plays on YouTube only",
  );
  await expect(page.locator("body")).toHaveAttribute("data-plays", "1");
  expect(page.context().pages()).toHaveLength(1);
  await page
    .context()
    .route("https://www.youtube.com/watch?v=dQw4w9WgXcQ", (route) =>
      route.fulfill({ body: "YouTube original" }),
    );
  const popup = page.waitForEvent("popup");
  await page
    .locator(".reader-video .video-failure")
    .getByRole("link", { name: "Open on YouTube", exact: true })
    .click();
  await expect(await popup).toHaveURL(
    "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
  );
  await expect(page.locator("body")).toHaveAttribute("data-plays", "2");
});

test("Space toggles the reader's player in view instead of paging", async ({
  page,
}) => {
  await stubYouTube(page);
  // With reduced motion a page moves scrollTop inside the keydown, before the
  // player's reply to that Space lands, so once data-state changes a
  // scrollTop of 0 is final.
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/e2e/header-fixture.html?view=reader&media=video");
  await page.keyboard.press("i");
  const player = page.locator(".video-embed iframe");
  await expect(player).toHaveAttribute("data-state", "1");
  const scroll = page.locator(".reader-scroll");
  const top = () => scroll.evaluate((element) => element.scrollTop);
  await scroll.evaluate((element) => {
    // Leave room to page, so a Space that paged would move scrollTop.
    const spacer = document.createElement("div");
    spacer.style.height = "2000px";
    element.append(spacer);
  });
  await page.keyboard.press(" ");
  await expect(player).toHaveAttribute("data-state", "2");
  await expect.poll(top).toBe(0);
  await page.keyboard.press(" ");
  await expect(player).toHaveAttribute("data-state", "1");
  await expect.poll(top).toBe(0);
  await expect(page.locator("body")).toHaveAttribute("data-plays", "1");
});

test("holding Space toggles the reader's player once and doesn't page", async ({
  page,
}) => {
  await stubYouTube(page);
  // With reduced motion a page moves scrollTop inside the keydown, before the
  // fresh Space's reply lands.
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/e2e/header-fixture.html?view=reader&media=video");
  await page.keyboard.press("i");
  const player = page.locator(".video-embed iframe");
  await expect(player).toHaveAttribute("data-state", "1");
  const scroll = page.locator(".reader-scroll");
  await scroll.evaluate((element) => {
    // Leave room to page, so a Space that paged would move scrollTop.
    const spacer = document.createElement("div");
    spacer.style.height = "2000px";
    element.append(spacer);
  });
  await logPlayerStates(player);
  await page.keyboard.down(" ");
  await expect(player).toHaveAttribute("data-state", "2");
  // A second down without an up is a key repeat.
  await page.keyboard.down(" ");
  await page.keyboard.down(" ");
  await page.keyboard.up(" ");
  await page.keyboard.press(" ");
  await expect(player).toHaveAttribute("data-state", "1");
  // A repeat that paged moved scrollTop inside its keydown, so it shows now.
  await expect
    .poll(() => scroll.evaluate((element) => element.scrollTop))
    .toBe(0);
  // Replies come in order, so a repeat that toggled logs its states before
  // the seek's buffering.
  await page.getByRole("link", { name: "1:30", exact: true }).click();
  await expect(player).toHaveAttribute("data-state-log", /^2,1,3(,|$)/);
});

test("Space pages past a Poster and a scrolled-away player, and leaves focused buttons alone", async ({
  page,
}) => {
  await stubYouTube(page);
  // Page at once: an animated page keeps writing scrollTop after it first
  // moves, and would undo the test's own scrolls (#58).
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.setViewportSize({ width: 1280, height: 500 });
  await page.goto("/e2e/header-fixture.html?view=reader&media=video");
  const scroll = page.locator(".reader-scroll");
  const top = () => scroll.evaluate((element) => element.scrollTop);
  await page.keyboard.press(" ");
  await expect.poll(top).toBeGreaterThan(0);
  await expect(page.locator(".video-embed iframe")).toHaveCount(0);
  await expect(page.locator("body")).not.toHaveAttribute("data-plays");

  await scroll.evaluate((element) => {
    element.scrollTop = 0;
  });
  await page.keyboard.press("i");
  const player = page.locator(".video-embed iframe");
  await expect(player).toHaveAttribute("data-state", "1");
  await scroll.evaluate((element) => {
    // Leave room to page once the player has scrolled away.
    const spacer = document.createElement("div");
    spacer.style.height = "2000px";
    element.append(spacer);
    const embed = element.querySelector(".video-embed");
    if (!embed) throw new Error("no reader player");
    element.scrollTop +=
      embed.getBoundingClientRect().bottom -
      element.getBoundingClientRect().top;
  });
  const before = await top();
  await page.keyboard.press(" ");
  await expect.poll(top).toBeGreaterThan(before);
  await expect(player).toHaveAttribute("data-state", "1");

  await scroll.evaluate((element) => {
    element.scrollTop = 0;
    const button = document.createElement("button");
    button.textContent = "Focused control";
    button.addEventListener("click", () => {
      button.dataset.clicks = String(Number(button.dataset.clicks ?? 0) + 1);
    });
    element.prepend(button);
    button.focus();
  });
  await logPlayerStates(player);
  await page.keyboard.press(" ");
  await expect(
    page.getByRole("button", { name: "Focused control" }),
  ).toHaveAttribute("data-clicks", "1");
  await expect.poll(top).toBe(0);
  // A Space that reached the player logs a state before the seek's buffering.
  await page.getByRole("link", { name: "1:30", exact: true }).click();
  await expect(player).toHaveAttribute("data-state-log", /^3(,|$)/);
});

test("i and chapter seeks on a Played video record no further Play", async ({
  page,
}) => {
  await stubYouTube(page);
  await page.goto("/e2e/header-fixture.html?view=reader&media=video");
  await page.keyboard.press("i");
  const player = page.locator(".video-embed iframe");
  await expect(player).toHaveAttribute("data-state", "1");
  await page.keyboard.press("i");
  await page.keyboard.press(" ");
  await expect(player).toHaveAttribute("data-state", "2");
  await page.keyboard.press("i");
  await expect(player).toHaveAttribute("data-state", "1");
  await page.getByRole("link", { name: "1:30", exact: true }).click();
  await expect(player).toHaveAttribute("data-seconds", "90");
  await expect(page.locator("body")).toHaveAttribute("data-plays", "1");
});
