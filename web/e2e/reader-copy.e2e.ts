import { phoneViewportMaxWidth } from "../src/viewport";
import { animationsFinished } from "./animations";
import { openReader } from "./reader";
import { expect, type Locator, type Page, test } from "./test";

// What the reader says and how it colours it, through the reader fixture
// (`web/src/e2e/header-fixture.tsx`), which passes the props App passes.
// Which body loads, and what Next and Keep change, are App's: their specs run
// through the App (reader-next.e2e.ts, reader-body.e2e.ts).

async function openFixtureReader(page: Page, params = "") {
  // A resize that hides an open More menu or action sheet closes its Overlay
  // with history.back(); a goto racing that traversal is aborted. The fixture's
  // reader pushes no entry of its own, so wait until no Overlay's is current.
  await page.waitForFunction(
    () => !(history.state as { semaOverlayID?: unknown } | null)?.semaOverlayID,
  );
  await page.goto(`/e2e/header-fixture.html?view=reader&${params}`);
  await page.locator(".app-header").waitFor();
  await animationsFinished(page.locator(".reader"));
}

test("the reading time counts the article's words, not its markup", async ({
  page,
}) => {
  // 660 words, each wrapped in markup six times its length: 3 minutes at 220
  // words a minute, where counting the markup would say 21.
  const words = Array.from(
    { length: 660 },
    () => '<span class="w a b c d e">word</span>',
  ).join(" ");
  await page.route("**/e2e/reader-body.html", (route) =>
    route.fulfill({ contentType: "text/html", body: `<p>${words}</p>` }),
  );
  await page.setViewportSize({ width: 1280, height: 800 });
  await openFixtureReader(page);
  const reader = openReader(page);
  await expect(reader.locator(".article-body")).toContainText("word word");
  await expect(reader.locator(".article-kicker")).toHaveText(
    "ARTICLE · 3 MIN READ",
  );
});

test("the reading time hides when there is no body", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await openFixtureReader(page, "body=none");
  const reader = openReader(page);
  await expect(reader.locator(".article-summary")).toBeVisible();
  await expect(reader.locator(".article-kicker")).toHaveText("ARTICLE");
});

for (const width of [390, 1280]) {
  test(`a Link Item without a body shows its summary and Open original, with no note, at ${width}px`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 800 });
    await openFixtureReader(page, "body=link");
    const article = openReader(page).locator(".article");
    await expect(article.locator(".article-summary")).toBeVisible();
    const original = article.getByRole("link", {
      name: "Open original",
      exact: true,
    });
    await expect(original).toBeVisible();
    await expect(original).toHaveAttribute(
      "href",
      "https://example.com/original",
    );
    await expect(article.locator(".original-required")).toHaveCount(0);
    await expect(
      article.getByRole("button", { name: "Try again" }),
    ).toHaveCount(0);
  });
}

test("a failed extraction says so plainly, and Try again re-extracts", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await openFixtureReader(page, "body=none");
  const note = openReader(page).locator(".original-required");
  await expect(note.locator("p")).toHaveText(
    "Sema couldn't extract this page's text.",
  );
  await expect(
    note.getByRole("link", { name: "Open original", exact: true }),
  ).toBeVisible();
  await note.getByRole("button", { name: "Try again" }).click();
  await expect(page.locator("body")).toHaveAttribute("data-retries", "1");
});

test("a titles-only Feed's Item keeps its note, with nothing to try again", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await openFixtureReader(page, "body=titles");
  const note = openReader(page).locator(".original-required");
  await expect(note.locator("p")).toHaveText(
    "This feed publishes titles only — there was never a body to fetch.",
  );
  await expect(
    note.getByRole("link", { name: "Open original", exact: true }),
  ).toBeVisible();
  await expect(note.getByRole("button", { name: "Try again" })).toHaveCount(0);
});

test("the phone toolbar's Keep is named Keep and says whether it is pressed", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 780 });
  await openFixtureReader(page);
  const toolbar = openReader(page).locator(".reader-bottom-actions");
  const keep = toolbar.getByRole("button", { name: "Keep", exact: true });
  await expect(keep).toHaveAttribute("aria-pressed", "false");
  await keep.click();
  await expect(keep).toHaveAttribute("aria-pressed", "true");
  // The glossary avoids "archive" for Keep and "remove" for Unkeep.
  await expect(toolbar.getByRole("button", { name: /archive/i })).toHaveCount(
    0,
  );
});

// The Original (GLOSSARY.md) has one name: "original" in mono chrome, "Open
// original" on buttons and sheet rows (#121, R27). A Reddit post is its Item's
// Original too.
for (const [kind, params] of [
  ["an article", ""],
  ["a Reddit post", "reddit=link&"],
] as const) {
  test(`the reader names the Original of ${kind} one way`, async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await openFixtureReader(page, params);
    const header = openReader(page).locator(".app-header--reader");
    const original = header.locator(".chrome-btn--original");
    await expect(original).toHaveAttribute("aria-label", "Open original");
    await expect(original.locator(".chrome-btn__label")).toHaveText("original");
    // A link to the Original in the article says "Open original" too, as the
    // Reddit intro's does.
    const href = await original.getAttribute("href");
    const links = openReader(page).locator(`.reddit-reader-actions a`);
    if (params) {
      await expect(links).toHaveAttribute("href", href ?? "");
      await expect(links).toHaveText("Open original");
    }

    // At 724px Send and the time-left pill move original into More.
    await page.setViewportSize({ width: phoneViewportMaxWidth, height: 800 });
    await openFixtureReader(page, `${params}send=1&expiring=1`);
    await openReader(page).locator(".chrome-overflow").click();
    await expect(page.getByRole("menu").getByRole("menuitem")).toHaveText([
      "copy link",
      "similar",
      "original",
    ]);

    await page.setViewportSize({ width: 390, height: 780 });
    await openFixtureReader(page, params);
    await openReader(page)
      .locator(".reader-bottom-actions")
      .getByRole("button", { name: "More actions" })
      .click();
    await expect(
      page.locator(".reader-action-sheet").getByRole("button"),
    ).toHaveText(["Copy link", "Similar", "Open original"]);
  });
}

test("the reader header shows the Destination's label as the user wrote it", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 800 });
  await openFixtureReader(page, "send=1");
  await expect(
    openReader(page).locator('[data-action="send"] .chrome-btn__label'),
  ).toHaveText("Send to reading list");
});

// Bone is the Keep colour everywhere (DESIGN.md): the header stays dark in both
// themes, so its Kept is `bone`; the phone toolbar follows the page, so it
// darkens to `bone-deep` on Proof Paper (#121, R12).
const bone = "rgb(232, 230, 225)";
const boneDeep = "rgb(74, 67, 57)";
const glyphColour = (control: Locator) =>
  control.evaluate((element) => {
    const icon = element.querySelector(".icon");
    return [
      getComputedStyle(element).color,
      icon ? getComputedStyle(icon).color : "no icon",
    ];
  });

for (const theme of ["dark", "light"] as const) {
  test(`a pressed Keep is Bone in the reader header, scrolled or not, in ${theme}`, async ({
    page,
  }) => {
    await page.emulateMedia({ colorScheme: theme });
    await page.setViewportSize({ width: 1280, height: 800 });
    await openFixtureReader(page);
    const header = openReader(page).locator(".app-header--reader");
    const keep = header.locator(".chrome-btn--hold");
    await keep.click();
    await expect(keep).toHaveAttribute("aria-pressed", "true");
    await expect.poll(() => glyphColour(keep)).toEqual([bone, bone]);

    await page.locator("#reader-last-line").waitFor();
    await page.locator(".reader-scroll").evaluate((element) => {
      element.scrollTop = 181;
    });
    await expect(header).toHaveAttribute("data-scrolled");
    await expect.poll(() => glyphColour(keep)).toEqual([bone, bone]);
  });

  test(`a pressed Keep is Bone on the phone toolbar in ${theme}`, async ({
    page,
  }) => {
    await page.emulateMedia({ colorScheme: theme });
    await page.setViewportSize({ width: 390, height: 780 });
    await openFixtureReader(page);
    const keep = openReader(page)
      .locator(".reader-bottom-actions")
      .getByRole("button", { name: "Keep", exact: true });
    await keep.click();
    await expect(keep).toHaveAttribute("aria-pressed", "true");
    const kept = theme === "dark" ? bone : boneDeep;
    await expect.poll(() => glyphColour(keep)).toEqual([kept, kept]);
  });

  for (const body of ["none", "link"]) {
    test(`Open original takes a neutral raised fill, not the Keep wash, with body=${body} in ${theme}`, async ({
      page,
    }) => {
      await page.emulateMedia({ colorScheme: theme });
      await page.setViewportSize({ width: 1280, height: 800 });
      await openFixtureReader(page, `body=${body}`);
      const original = openReader(page)
        .locator(".article")
        .getByRole("link", { name: "Open original", exact: true });
      await expect(original).toBeVisible();
      // `surface-raised` with a control border: Darkroom Raised, or white on
      // Proof Paper.
      await expect(original).toHaveCSS(
        "background-color",
        theme === "dark" ? "rgb(23, 24, 26)" : "rgb(255, 255, 255)",
      );
      await expect(original).toHaveCSS(
        "border-top-color",
        theme === "dark" ? "rgb(50, 51, 53)" : "rgb(201, 197, 188)",
      );
    });
  }
}

/** A computed colour as 0–255 channels and an alpha, whether Chromium writes
 * it as rgb() or, for a color-mix(), as color(srgb …). */
function channels(colour: string) {
  const srgb = colour.match(
    /color\(srgb ([\d.]+) ([\d.]+) ([\d.]+)(?: \/ ([\d.]+))?\)/,
  );
  if (srgb)
    return [
      ...srgb.slice(1, 4).map((value) => Math.round(Number(value) * 255)),
      Number(srgb[4] ?? 1),
    ];
  const rgb = colour.match(/rgba?\((\d+), (\d+), (\d+)(?:, ([\d.]+))?\)/);
  if (!rgb) throw new Error(`unparsed colour ${colour}`);
  return [...rgb.slice(1, 4).map(Number), Number(rgb[4] ?? 1)];
}

// DESIGN.md: the phone reader's nav bar, toolbar and More sheet are page
// material and follow the theme, the sheet with the bars' 7px corners and no
// shadow; the desktop reader header stays dark (#121, R13, R24).
test("the phone reader's bars and More sheet are Proof Paper in the light theme, and the desktop header stays dark", async ({
  page,
}) => {
  await page.emulateMedia({ colorScheme: "light" });
  await page.setViewportSize({ width: 390, height: 780 });
  await openFixtureReader(page);
  const reader = openReader(page);
  const background = (locator: Locator) =>
    locator.evaluate((element) => getComputedStyle(element).backgroundColor);
  // Proof Paper (#edebe6), translucent.
  const paper = [237, 235, 230];
  expect(
    channels(await background(reader.locator(".app-header--reader"))),
  ).toEqual([...paper, 0.8]);
  expect(
    channels(await background(reader.locator(".reader-bottom-actions"))),
  ).toEqual([...paper, 0.8]);
  await reader
    .locator(".reader-bottom-actions")
    .getByRole("button", { name: "More actions" })
    .click();
  const sheet = page.locator(".reader-action-sheet");
  await expect(sheet).toBeVisible();
  expect(channels(await background(sheet))).toEqual([...paper, 0.92]);
  await expect(sheet).toHaveCSS("border-top-left-radius", "7px");
  await expect(sheet).toHaveCSS("box-shadow", "none");

  await page.setViewportSize({ width: 1280, height: 800 });
  await openFixtureReader(page);
  // Chrome on Paper (#14161a), as the grid header.
  await expect(openReader(page).locator(".app-header--reader")).toHaveCSS(
    "background-color",
    "rgb(20, 22, 26)",
  );
});
