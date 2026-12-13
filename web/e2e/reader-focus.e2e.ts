import { clickCellTitle, openGrid } from "./grid-fixture";
import { pressToScroll } from "./key-scroll";
import { openReader, touchReader } from "./reader";
import { settledScrollExtent } from "./scroll-extent";
import { expect, type Page, test } from "./test";
import { stubYouTube } from "./youtube-stub";

// Where focus goes as the reader opens and closes is App's: it opens the
// reader from the grid's Cursor and hands focus back to the grid, so these run
// through the App (#88, #90). The fixture has no grid to return to.

const body = Array.from(
  { length: 40 },
  (_, index) =>
    `<p>Paragraph ${index + 1} of an article long enough to page through by keyboard.</p>`,
).join("");

const scroller = (page: Page) => openReader(page).locator(".reader-scroll");
const scrollTop = (page: Page) =>
  scroller(page).evaluate((element) => element.scrollTop);
const focusedScroller = (page: Page) =>
  page.evaluate(() =>
    Boolean(
      document.activeElement?.matches(".reader:not(.closing) .reader-scroll"),
    ),
  );

test("opening the reader by Enter lets the keys page the article at once", async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await openGrid(page, "body", false, "M", { body });
  await page.keyboard.press("Enter");
  await expect(openReader(page).locator(".article-body")).toContainText(
    "Paragraph 40",
  );
  await expect.poll(() => focusedScroller(page)).toBe(true);
  await expect.poll(() => scrollTop(page)).toBe(0);

  await page.keyboard.press("Space");
  await expect.poll(() => scrollTop(page)).toBeGreaterThan(0);
  const extent = await settledScrollExtent(scroller(page));
  await pressToScroll(page, scroller(page), "End");
  await expect.poll(() => scrollTop(page)).toBe(extent);
  await pressToScroll(page, scroller(page), "Home");
  await expect.poll(() => scrollTop(page)).toBe(0);
  await pressToScroll(page, scroller(page), "ArrowDown");
  await expect.poll(() => scrollTop(page)).toBeGreaterThan(0);
  await page.keyboard.press("PageDown");
  // The reader's page step is most of the viewport, far past an arrow's.
  await expect.poll(() => scrollTop(page)).toBeGreaterThan(300);
});

test("opening the reader by click lets Space page the article", async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  // An image cell's title sits clear of its action row.
  const { cell } = await openGrid(page, "image", false, "M", { body });
  await clickCellTitle(cell);
  await expect(openReader(page).locator(".article-body")).toContainText(
    "Paragraph 40",
  );
  await expect.poll(() => focusedScroller(page)).toBe(true);
  await expect.poll(() => scrollTop(page)).toBe(0);
  await page.keyboard.press("Space");
  await expect.poll(() => scrollTop(page)).toBeGreaterThan(0);
});

/** What has focus, and whether it is inside the open reader. */
const focusPlace = (page: Page) =>
  page.evaluate(() => {
    const active = document.activeElement;
    if (!active) return { inside: false, name: "none" };
    return {
      inside: Boolean(active.closest(".reader:not(.closing)")),
      name: `${active.tagName.toLowerCase()} ${active.getAttribute("aria-label") ?? active.textContent?.trim().slice(0, 30)}`,
    };
  });

/** Where each of `presses` presses of `key` leaves focus: in the open reader,
 * in a layer laid over the page beside it (the Dock or the reader's player,
 * the notice stack), on the page itself as Tab passes the browser's own
 * controls, or anywhere else, such as the shell behind the reader. */
async function tabWalk(page: Page, key: string, presses: number) {
  const stops: { where: string; name: string }[] = [];
  for (let press = 0; press < presses; press++) {
    await page.keyboard.press(key);
    stops.push(
      await page.evaluate(() => {
        const active = document.activeElement;
        if (!active || active === document.body)
          return { where: "page", name: "page" };
        const name = `${active.tagName.toLowerCase()} ${active.getAttribute("aria-label") ?? active.getAttribute("alt") ?? active.textContent?.trim().slice(0, 30)}`;
        if (active.closest(".reader:not(.closing)"))
          return { where: "reader", name };
        if (active.closest(".video-stage, .notice-stack"))
          return { where: "layer", name };
        return { where: "outside", name };
      }),
    );
  }
  return stops;
}

// The app shell behind the reader is inert, so Tab and Shift+Tab walk the
// reader's own controls, its header's and its images' included, and never the
// grid's; past the reader's last stop they pass the browser's own controls and
// come back round (#202).
for (const width of [724, 859, 1280]) {
  test(`Tab and Shift+Tab from the article stay inside the reader at ${width}px`, async ({
    page,
  }) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.setViewportSize({ width, height: 800 });
    await openGrid(page, "image", false, "M", {
      second: "article",
      body: `<p>An article with <a href="https://example.com/a">a link</a>.</p><img src="/media/e2e/lightbox-images/2.svg" width="1600" height="1000" alt="Second">${body}`,
    });
    await page.keyboard.press("Enter");
    await expect(openReader(page).locator(".article-body")).toContainText(
      "Paragraph 40",
    );
    for (const key of ["Tab", "Shift+Tab"]) {
      await scroller(page).focus();
      const stops = await tabWalk(page, key, 40);
      expect(
        stops
          .filter((stop) => stop.where !== "reader" && stop.where !== "page")
          .map((stop) => stop.name),
        key,
      ).toEqual([]);
      // Either way round reaches the reader's header, its article and the
      // image that opens the Peek.
      expect(stops.map((stop) => stop.name)).toEqual(
        expect.arrayContaining([
          "button Back to grid",
          "a a link",
          "img Second",
        ]),
      );
    }
  });
}

// The reader holds Tab only through the inert shell behind it, so the layers
// laid over the page beside it, a Docked video and the notice stack's Undo,
// stay in Tab's walk while it is open (#202).
for (const key of ["Tab", "Shift+Tab"]) {
  test(`${key} over the reader reaches a Docked video and an Undo toast at 1280px`, async ({
    page,
  }) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.setViewportSize({ width: 1280, height: 800 });
    await stubYouTube(page);
    await openGrid(page, "youtube", false, "M", { second: true, kept: true });
    await page.keyboard.press("i");
    await expect(page.locator(".video-stage iframe")).toHaveAttribute(
      "data-state",
      "1",
    );
    await page.keyboard.press("Escape");
    await expect(
      page.getByRole("region", { name: "Docked video: Image article" }),
    ).toBeVisible();
    await clickCellTitle(page.locator('[data-item-id="other"]'));
    await expect(openReader(page)).toHaveAttribute("aria-label", "Other image");
    await page.keyboard.press("f");
    const undo = page.locator(".finish-undo-toast");
    await expect(undo.locator("> span")).toHaveText("Unkept");
    // A pointer over the toast holds its 8s while Tab walks.
    await undo.hover();
    await scroller(page).focus();
    const stops = await tabWalk(page, key, 60);
    expect(
      stops.filter((stop) => stop.where === "outside").map((stop) => stop.name),
    ).toEqual([]);
    expect(
      stops.filter((stop) => stop.where === "layer").map((stop) => stop.name),
    ).toEqual(expect.arrayContaining(["button Undo", "button Close video"]));
    expect(stops.map((stop) => stop.where)).toContain("reader");
  });
}

/** A long body that opens with a link, so a spec can leave focus on it. */
const linkedBody = `<p>An article with <a href="https://example.com/a">a link</a>.</p>${body}`;

/** Opens the reader by Enter on the first of three articles, loaded. */
async function openFirstOfThree(page: Page, width: number) {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.setViewportSize({ width, height: 800 });
  await openGrid(page, "body", false, "M", {
    second: "article",
    third: true,
    body: linkedBody,
  });
  await page.keyboard.press("Enter");
  const title = openReader(page).locator(".article h1");
  await expect(title).toHaveText("Image article");
  await expect(openReader(page).locator(".article-body")).toContainText(
    "Paragraph 40",
  );
  return title;
}

// Every Item change focuses the article, as opening does, so a clicked Next
// leaves Space to page the new Item, not to press Next again and skip one
// (#202, R2-2).
const clickedNexts = [
  { width: 1280, way: "the header's Next", name: /^Next item$/i },
  { width: 390, way: "the toolbar's Next", name: /^Next item$/i },
  {
    width: 1280,
    way: "the footer's Next",
    name: /^Continue to the next item$/i,
  },
];
for (const { width, way, name } of clickedNexts) {
  test(`after a click on ${way} at ${width}px, Space pages the new Item`, async ({
    page,
  }) => {
    const title = await openFirstOfThree(page, width);
    await openReader(page)
      .getByRole("button", { name })
      .filter({ visible: true })
      .click();
    await expect(title).toHaveText("Other article");
    await expect.poll(() => focusedScroller(page)).toBe(true);
    await expect.poll(() => scrollTop(page)).toBe(0);
    await page.keyboard.press("Space");
    await expect.poll(() => scrollTop(page)).toBeGreaterThan(0);
    await expect(title).toHaveText("Other article");
  });
}

test("Next by key from a body link focuses the new Item's article", async ({
  page,
}) => {
  const title = await openFirstOfThree(page, 1280);
  await openReader(page).getByRole("link", { name: "a link" }).focus();
  await page.keyboard.press("j");
  await expect(title).toHaveText("Other article");
  await expect.poll(() => focusedScroller(page)).toBe(true);
});

test("Next by swipe from a body link focuses the new Item's article", async ({
  page,
}) => {
  const title = await openFirstOfThree(page, 390);
  await openReader(page).getByRole("link", { name: "a link" }).focus();
  await touchReader(page, "touchstart", 320);
  await touchReader(page, "touchmove", 60);
  await touchReader(page, "touchend", 60);
  await expect(title).toHaveText("Other article");
  await expect.poll(() => focusedScroller(page)).toBe(true);
});

test("opening a Story Source focuses its article", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.setViewportSize({ width: 1280, height: 800 });
  await openGrid(page, "image", false, "M", { story: true, body });
  await page.keyboard.press("Enter");
  const reader = openReader(page);
  const title = reader.locator(".article h1");
  await expect(title).toHaveText("Image article");
  await reader
    .locator(".reader-sources")
    .getByRole("button", { name: "Wire", exact: true })
    .click();
  await expect(title).toHaveText("Another headline");
  await expect.poll(() => focusedScroller(page)).toBe(true);
});

test("closing the reader leaves focus and the Cursor on the last Item it showed", async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await openGrid(page, "body", false, "M", { second: "article", body });
  await page.keyboard.press("Enter");
  const title = openReader(page).locator(".article h1");
  await expect(title).toHaveText("Image article");
  await page.keyboard.press("j");
  await expect(title).toHaveText("Other article");
  await page.keyboard.press("Escape");
  await expect(page.locator(".reader")).toHaveCount(0);
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          document.activeElement
            ?.closest<HTMLElement>("[data-item-id]")
            ?.matches('[data-item-id="other"]') ?? false,
      ),
    )
    .toBe(true);
  // Enter opens the Item under the Cursor: the second, not the one the
  // reader opened on.
  await page.keyboard.press("Enter");
  await expect(title).toHaveText("Other article");
});

// Next changes more than the dialog's name: one polite live region in the
// reader says the new Item's title, and a missing body's note is a status, so
// a screen reader hears both (#202, R2-6).
test("Next announces the new Item's title, and a missing body's note is a status", async ({
  page,
}) => {
  await openFirstOfThree(page, 1280);
  const reader = openReader(page);
  const live = reader.locator('[aria-live="polite"]');
  await expect(live).toHaveCount(1);
  await page.route("**/archive/peek.html", (route) =>
    route.fulfill({ status: 503, body: "unavailable" }),
  );
  await page.keyboard.press("j");
  await expect(live).toHaveText("Other article");
  const note = reader.getByRole("status");
  await expect(note).toHaveText("The article didn't load.");
  await page.keyboard.press("j");
  await expect(live).toHaveText("Third article");
});

// A control that goes as it is pressed takes focus with it; the reader puts
// it back on the article rather than the page, so Tab starts inside the reader
// (#202, R2-20).
test("an offline Try again keeps focus inside the reader at 390px", async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.setViewportSize({ width: 390, height: 800 });
  await openGrid(page, "body", false, "M", { body });
  await page.route("**/archive/peek.html", (route) => route.abort());
  await page.keyboard.press("Enter");
  const note = openReader(page).locator(".original-required");
  await expect(note.locator("p")).toHaveText("The article didn't load.");
  const tried = page.waitForRequest("**/archive/peek.html");
  await note.getByRole("button", { name: "Try again" }).click();
  await tried;
  await expect(note.locator("p")).toHaveText("The article didn't load.");
  await expect.poll(() => focusPlace(page)).toMatchObject({ inside: true });
  await page.keyboard.press("Tab");
  await expect.poll(() => focusPlace(page)).toMatchObject({ inside: true });
});

test("Play on an article's video keeps focus inside the reader at 1280px", async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.setViewportSize({ width: 1280, height: 800 });
  await stubYouTube(page, { controls: true });
  await openGrid(page, "body", false, "M", {
    body: `<p>Before the video.</p><a class="media-card" href="https://www.youtube.com/watch?v=dQw4w9WgXcQ" title="Project breakdown" target="_blank"><span class="media-card-thumbnail"><img src="/media/e2e/reader-media/0.svg" alt=""><span class="video-card-play" aria-hidden="true"></span></span><span class="video-provider-strip"><b>YOUTUBE</b><i></i><span>www.youtube.com/watch?v=dQw4w9WgXcQ</span><strong>Watch<span class="media-card-open"></span></strong></span></a>${body}`,
  });
  await page.keyboard.press("Enter");
  const reader = openReader(page);
  await reader
    .getByRole("button", { name: "Play Project breakdown", exact: true })
    .click();
  await expect(reader.locator(".reader-video iframe")).toHaveCount(1);
  await expect.poll(() => focusPlace(page)).toMatchObject({ inside: true });
  await page.keyboard.press("Tab");
  await expect.poll(() => focusPlace(page)).toMatchObject({ inside: true });
});

// Keyboard help, the reader's More sheet and the grid's action sheet mount
// outside the app shell, so the inert shell behind the reader leaves help
// usable over it: Tab walks help's own controls, and Escape gives the article
// back its keys (#202, #208).
for (const width of [390, 1280]) {
  test(`keyboard help over the reader stays usable while the shell is inert at ${width}px`, async ({
    page,
  }) => {
    const title = await openFirstOfThree(page, width);
    await page.keyboard.press("?");
    const help = page.getByRole("dialog", { name: "Keyboard" });
    await expect(help).toBeVisible();
    const inHelp: boolean[] = [];
    for (let press = 0; press < 6; press++) {
      await page.keyboard.press("Tab");
      inHelp.push(
        await help.evaluate((dialog) =>
          dialog.contains(document.activeElement),
        ),
      );
    }
    expect(inHelp).toEqual(Array(6).fill(true));
    const shortcuts = help.getByRole("checkbox");
    const checked = await shortcuts.isChecked();
    await shortcuts.click();
    await expect(shortcuts).toBeChecked({ checked: !checked });
    await shortcuts.click();
    await page.keyboard.press("Escape");
    await expect(help).toHaveCount(0);
    await expect.poll(() => focusPlace(page)).toMatchObject({ inside: true });
    await page.keyboard.press("j");
    await expect(title).toHaveText("Other article");
  });
}
