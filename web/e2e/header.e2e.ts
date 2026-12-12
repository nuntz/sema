import { writeFile } from "node:fs/promises";
import {
  compactHeaderMaxWidth,
  phoneViewportMaxWidth,
  smallPhoneMaxWidth,
  wideReaderMinWidth,
} from "../src/viewport";
import { animationsFinished } from "./animations";
import {
  everyLabel,
  headerYieldErrors,
  openReader,
  readerHeaderFit,
} from "./reader";
import { settledScrollExtent } from "./scroll-extent";
import { activateStandalone, simulateStatusBar } from "./standalone";
import { expect, type Locator, type Page, test } from "./test";

async function openFixture(
  page: Page,
  view: "grid" | "reader",
  font: "loaded" | "blocked" = "blocked",
) {
  await page.goto(`/e2e/header-fixture.html?view=${view}&font=${font}`);
  await page.locator(".app-header").waitFor();
  await page.evaluate(() => document.fonts.ready);
  if (view === "reader") await animationsFinished(page.locator(".reader"));
}

async function scrollReaderPastHeadline(page: Page) {
  await page.locator("#reader-last-line").waitFor();
  await page.locator(".reader-scroll").evaluate((element) => {
    element.scrollTop = 181;
  });
  await expect(page.locator(".app-header")).toHaveAttribute(
    "data-scrolled",
    "",
  );
}

test("grid and reader share brand chrome and a 2px bottom band", async ({
  page,
}, testInfo) => {
  await page.setViewportSize({ width: 1544, height: 900 });
  await openFixture(page, "grid", "loaded");
  const gridBrand = await page.locator(".app-header__brand").screenshot();
  const gridBandHeight = await page
    .locator(".app-header")
    .evaluate((header) =>
      Number.parseFloat(getComputedStyle(header, "::after").height),
    );

  await openFixture(page, "reader", "loaded");
  const readerBrand = await page.locator(".app-header__brand").screenshot();
  const readerBandHeight = await page
    .locator(".app-header")
    .evaluate((header) =>
      Number.parseFloat(getComputedStyle(header, "::after").height),
    );

  // Keep both captures, so a mismatch in CI can be seen, not only counted in bytes.
  await writeFile(testInfo.outputPath("grid-brand.png"), gridBrand);
  await writeFile(testInfo.outputPath("reader-brand.png"), readerBrand);
  expect(readerBrand).toEqual(gridBrand);
  // A will-change: transform layer loses LCD text antialiasing, so a resting reader that kept it
  // would render its text unlike the grid wherever LCD text is on (CI's Ubuntu, not every desktop).
  await expect
    .poll(() =>
      page
        .locator(".reader")
        .evaluate((reader) => getComputedStyle(reader).willChange),
    )
    .toBe("auto");
  expect(gridBandHeight).toBe(2);
  expect(readerBandHeight).toBe(gridBandHeight);
});

test("both desktop views use the same 56px mono control geometry", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1544, height: 900 });
  for (const view of ["grid", "reader"] as const) {
    await openFixture(page, view, "loaded");
    const geometry = await page.evaluate(() => {
      const header = document.querySelector(".app-header");
      const mark = document.querySelector(".app-header__brand svg");
      if (!header || !mark)
        throw new Error("Shared header geometry is missing");
      const controls = [
        ...document.querySelectorAll(
          ".app-header :is(.segmented__item, .chrome-btn, .chrome-icon, .reader-back)",
        ),
      ].filter((element) => element.getClientRects().length > 0);
      const sans = [...header.querySelectorAll("*")].filter((element) =>
        getComputedStyle(element).fontFamily.includes("Instrument Sans"),
      );
      return {
        header: header.getBoundingClientRect(),
        mark: mark.getBoundingClientRect(),
        bandHeight: Number.parseFloat(
          getComputedStyle(header, "::after").height,
        ),
        controls: controls.map((element) => element.getBoundingClientRect()),
        sansCount: sans.length,
      };
    });

    expect(geometry.header.height).toBe(56);
    expect(geometry.mark.x).toBe(20);
    expect(geometry.mark.y).toBe(18);
    expect(geometry.mark.width).toBe(20);
    expect(geometry.mark.height).toBe(20);
    expect(geometry.bandHeight).toBe(2);
    expect(geometry.controls.every((control) => control.height === 30)).toBe(
      true,
    );
    expect(geometry.controls.every((control) => control.y === 13)).toBe(true);
    expect(geometry.sansCount).toBe(view === "reader" ? 2 : 1);
  }
});

test("responsive type scales preserve the UI floor and reader targets", async ({
  page,
}) => {
  for (const [width, expected] of [
    [
      1544,
      {
        tokens: ["0.8125rem", "0.9375rem", "1.0625rem", "0.8125rem"],
        chrome: "13px",
        wordmark: "17px",
        article: "21px",
        title: "44px",
      },
    ],
    [
      390,
      {
        tokens: ["0.875rem", "1rem", "1.125rem", "0.875rem"],
        chrome: "14px",
        wordmark: "18px",
        article: "19px",
        title: "30px",
      },
    ],
  ] as const) {
    await page.setViewportSize({ width, height: 900 });
    await openFixture(page, "grid", "loaded");
    const gridType = await page.evaluate(() => {
      const root = getComputedStyle(document.documentElement);
      const fontSize = (selector: string) => {
        const element = document.querySelector(selector);
        if (!element) throw new Error(`Missing ${selector}`);
        return getComputedStyle(element).fontSize;
      };
      return {
        tokens: ["--type-xs", "--type-sm", "--type-md", "--type-chip"].map(
          (token) => root.getPropertyValue(token).trim(),
        ),
        chrome: fontSize(".segmented__item"),
        wordmark: fontSize(".app-mark > span"),
      };
    });
    expect(gridType).toEqual({
      tokens: expected.tokens,
      chrome: expected.chrome,
      wordmark: expected.wordmark,
    });

    await openFixture(page, "reader", "loaded");
    await page.locator("#reader-last-line").waitFor();
    const readerType = await page.evaluate(() => ({
      article: getComputedStyle(
        document.querySelector(".article-body") as Element,
      ).fontSize,
      title: getComputedStyle(document.querySelector(".article h1") as Element)
        .fontSize,
    }));
    expect(readerType).toEqual({
      article: expected.article,
      title: expected.title,
    });
  }
});

for (const font of ["loaded", "blocked"] as const) {
  for (const width of [1280, 1366, 1544, 1920]) {
    test(`reader slot aligns at ${width}px with the webfont ${font}`, async ({
      page,
    }) => {
      await page.setViewportSize({ width, height: 900 });
      await openFixture(page, "reader", font);

      const geometry = await page.evaluate(() => {
        const rect = (selector: string) => {
          const element = document.querySelector(selector);
          if (!element) throw new Error(`Missing ${selector}`);
          return element.getBoundingClientRect();
        };
        return {
          article: rect(".article h1").left,
          crumb: rect(".reader-crumb").left,
          title: rect(".reader-title").left,
          favicon: rect(".reader-favicon").left,
        };
      });

      expect(Math.abs(geometry.crumb - geometry.article)).toBeLessThanOrEqual(
        1,
      );
      expect(Math.abs(geometry.title - geometry.article)).toBeLessThanOrEqual(
        1,
      );
      expect(
        Math.abs(geometry.article - geometry.favicon - 29),
      ).toBeLessThanOrEqual(1);
    });
  }
}

test("desktop reader progress follows the article measure inside the band", async ({
  page,
}) => {
  for (const width of [1000, 1280, 1524]) {
    await page.setViewportSize({ width, height: 900 });
    await openFixture(page, "reader", "loaded");
    await scrollReaderPastHeadline(page);

    const geometry = await page.evaluate(() => {
      const article = document.querySelector(".article h1");
      const header = document.querySelector(".app-header");
      const progress = document.querySelector(".read-progress");
      if (!article || !header || !progress)
        throw new Error("Reader progress geometry is missing");
      return {
        article: article.getBoundingClientRect(),
        bandHeight: Number.parseFloat(
          getComputedStyle(header, "::after").height,
        ),
        header: header.getBoundingClientRect(),
        progress: progress.getBoundingClientRect(),
      };
    });

    expect(
      Math.abs(geometry.progress.left - geometry.article.left),
    ).toBeLessThanOrEqual(1);
    if (width === 1000) {
      expect(
        Math.abs(geometry.progress.width - geometry.article.width),
      ).toBeLessThanOrEqual(1);
    } else {
      expect(Math.abs(geometry.progress.width - 640)).toBeLessThanOrEqual(1);
    }
    expect(geometry.progress.height).toBe(2);
    expect(geometry.bandHeight).toBe(2);
    expect(geometry.progress.bottom).toBe(geometry.header.bottom);
  }
});

test("scrolled reader title uses sans without overflowing desktop chrome", async ({
  page,
}) => {
  for (const width of [wideReaderMinWidth, 1280, 1400, 1524]) {
    await page.setViewportSize({ width, height: 900 });
    await openFixture(page, "reader", "loaded");
    await scrollReaderPastHeadline(page);

    const layout = await page.evaluate(() => {
      const header = document.querySelector(".app-header");
      const title = document.querySelector(".reader-title");
      if (!header || !title) throw new Error("Reader title is missing");
      return {
        clientWidth: header.clientWidth,
        fontFamily: getComputedStyle(title).fontFamily,
        scrollWidth: header.scrollWidth,
        titleClientWidth: title.clientWidth,
        titleScrollWidth: title.scrollWidth,
      };
    });

    expect(layout.fontFamily).toContain("Instrument Sans");
    expect(layout.scrollWidth).toBe(layout.clientWidth);
    if (width === 1524) {
      expect(layout.titleScrollWidth).toBeLessThanOrEqual(
        layout.titleClientWidth,
      );
    }
  }
});

test("scrolled reader actions adopt their desktop posture", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await openFixture(page, "reader", "loaded");
  await scrollReaderPastHeadline(page);

  const quietButtons = page.locator(".app-header--reader .chrome-btn--quiet");
  await expect(quietButtons).toHaveCount(5);
  const expectedColors = await page.evaluate(() => {
    const header = document.querySelector(".app-header");
    if (!header) throw new Error("Reader header is missing");
    const probe = document.createElement("i");
    probe.style.backgroundColor = "var(--surface-chrome-raised)";
    // A pressed Keep is Bone, not lime (#121).
    probe.style.color = "var(--chrome-fg-kept)";
    document.body.append(probe);
    const colors = {
      header: getComputedStyle(header).backgroundColor,
      kept: getComputedStyle(probe).color,
      raised: getComputedStyle(probe).backgroundColor,
    };
    probe.remove();
    return colors;
  });

  await expect
    .poll(() =>
      quietButtons.evaluateAll((buttons) =>
        buttons.map((button) => getComputedStyle(button).backgroundColor),
      ),
    )
    .toEqual(Array(5).fill(expectedColors.header));
  expect(
    await quietButtons
      .locator(".chrome-btn__label")
      .evaluateAll((labels) =>
        labels.every((label) => getComputedStyle(label).display === "none"),
      ),
  ).toBe(true);

  const keep = page.locator(".chrome-btn--hold");
  await expect
    .poll(() =>
      keep.evaluate((button) => getComputedStyle(button).backgroundColor),
    )
    .toBe(expectedColors.raised);
  await expect(
    page.locator(".chrome-btn--prev .chrome-btn__label"),
  ).toBeVisible();

  await keep.click();
  await expect(keep).toHaveAttribute("aria-pressed", "true");
  await expect
    .poll(() => keep.evaluate((button) => getComputedStyle(button).color))
    .toBe(expectedColors.kept);

  await page.setViewportSize({ width: 1000, height: 900 });
  await openFixture(page, "reader", "loaded");
  await scrollReaderPastHeadline(page);
  await expect(
    page.locator(".chrome-btn--prev .chrome-btn__label"),
  ).toBeHidden();
});

// Scrolled, the desktop header drops its labels; each control keeps its name,
// and a tooltip names it with its key (#117, R6).
for (const width of [wideReaderMinWidth, 1280]) {
  test(`scrolled reader controls keep their names and name their keys at ${width}px`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 900 });
    await openFixture(page, "reader", "loaded");
    await scrollReaderPastHeadline(page);
    const header = page.locator(".app-header--reader");
    await expect(header).toMatchAriaSnapshot(`
      - button "Keep" [pressed=false]
      - button "Copy link"
      - button "Similar"
      - link "Open original"
    `);
    for (const [role, name, key] of [
      ["button", "Keep", "f"],
      ["button", "Copy link", "c"],
      ["button", "Similar", "r"],
      ["link", "Open original", "v"],
    ] as const) {
      const control = header.getByRole(role, { name, exact: true });
      await control.hover();
      const tooltip = control.locator(".tooltip-bubble");
      await expect(tooltip).toBeVisible();
      await expect(tooltip).toHaveText(`${name}${key}`);
    }
  });
}

// At 724px, Send and an Item about to Expire move copy link, similar and
// original into the header's More menu, an Overlay like any other (#117, R8;
// #120, R3). At 859px they fit beside a short Feed name, so a long one moves
// them there.
for (const { width, params } of [
  { width: phoneViewportMaxWidth, params: "send=1&expiring=1" },
  { width: compactHeaderMaxWidth - 1, params: "send=1&expiring=1&feed=long" },
]) {
  test(`the reader's More menu behaves as an Overlay at ${width}px`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 800 });
    // `lightbox` opens the reader as an Overlay, so Escape and Back can close it.
    await page.goto(
      `/e2e/header-fixture.html?view=reader&${params}&lightbox=1`,
    );
    const reader = openReader(page);
    await expect(reader.locator(".reader-life")).toContainText("left");
    const more = reader.locator(".chrome-overflow");
    const menu = page.getByRole("menu");
    const items = menu.getByRole("menuitem");

    await more.click();
    await expect(items).toHaveText(["copy link", "similar", "original"]);
    await expect(items.first()).toBeFocused();
    await page.keyboard.press("ArrowDown");
    await expect(items.nth(1)).toBeFocused();
    await page.keyboard.press("ArrowDown");
    await expect(items.nth(2)).toBeFocused();
    await page.keyboard.press("ArrowDown");
    await expect(items.first()).toBeFocused();
    await page.keyboard.press("ArrowUp");
    await expect(items.nth(2)).toBeFocused();
    await page.keyboard.press("Home");
    await expect(items.first()).toBeFocused();
    await page.keyboard.press("End");
    await expect(items.nth(2)).toBeFocused();

    // Escape closes the menu and hands focus back to More; a second Escape,
    // with no menu left, closes the reader.
    await page.keyboard.press("Escape");
    await expect(menu).toHaveCount(0);
    await expect(more).toBeFocused();
    await expect(reader.locator(".article h1")).toBeVisible();

    // A pointerdown outside the menu closes it, and leaves the reader open.
    await more.click();
    await expect(items.first()).toBeFocused();
    await reader.locator(".article h1").click();
    await expect(menu).toHaveCount(0);

    // Back closes the menu, then the reader.
    await more.click();
    await expect(items.first()).toBeFocused();
    await page.goBack();
    await expect(menu).toHaveCount(0);
    // The reader is still there to open it again.
    await more.click();
    await expect(items.first()).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(menu).toHaveCount(0);
    await page.goBack();
    await expect(page.locator(".reader")).toHaveCount(0);
  });
}

const fixtureFeed = "top scoring links";

for (const params of ["", "send=1", "expiring=1", "send=1&expiring=1"]) {
  test(`the reader header gives up space in order${params ? ` with ${params}` : ""}`, async ({
    page,
  }) => {
    for (const width of [
      phoneViewportMaxWidth,
      compactHeaderMaxWidth - 1,
      compactHeaderMaxWidth,
      wideReaderMinWidth - 1,
      wideReaderMinWidth,
      1280,
    ]) {
      await page.setViewportSize({ width, height: 800 });
      await page.goto(
        `/e2e/header-fixture.html?view=reader&font=loaded&${params}`,
      );
      await expect(page.locator(".reader-crumb__source")).toHaveText(
        fixtureFeed,
      );
      await expect
        .poll(
          async () => [
            width,
            ...headerYieldErrors(
              await readerHeaderFit(page),
              params.includes("expiring"),
            ),
          ],
          { message: `at ${width}px` },
        )
        .toEqual([width]);
    }
    // With neither Send nor the pill, the widest checked header gives nothing
    // up, and with both the narrowest moves copy link, similar and original
    // into More.
    if (!params)
      await expect
        .poll(() => readerHeaderFit(page))
        .toMatchObject({ labels: everyLabel, nameShown: fixtureFeed.length });
    if (params === "send=1&expiring=1") {
      await page.setViewportSize({ width: phoneViewportMaxWidth, height: 800 });
      await expect
        .poll(() => readerHeaderFit(page))
        .toMatchObject({ more: true, labels: [], sendLabel: false });
    }
  });
}

test("phone reader progress remains full width and scroll-gated", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 780 });
  await openFixture(page, "reader", "loaded");
  const progress = page.locator(".read-progress");
  const geometry = () =>
    progress.evaluate((element) => {
      const rect = element.getBoundingClientRect();
      return {
        background: getComputedStyle(element).backgroundColor,
        left: rect.left,
        opacity: getComputedStyle(element).opacity,
        transform: getComputedStyle(element).transform,
        width: rect.width,
      };
    });

  expect(await geometry()).toEqual({
    background: "rgba(0, 0, 0, 0)",
    left: 0,
    opacity: "0",
    transform: "none",
    width: 390,
  });

  await scrollReaderPastHeadline(page);
  expect(await geometry()).toEqual({
    background: "rgba(0, 0, 0, 0)",
    left: 0,
    opacity: "1",
    transform: "none",
    width: 390,
  });
});

test("segmented pills preserve v1 gaps while items own the hit target", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1544, height: 900 });
  await openFixture(page, "grid");

  const tracks = await page.locator(".segmented").evaluateAll((elements) =>
    elements.map((track) => {
      const trackRect = track.getBoundingClientRect();
      const items = [...track.querySelectorAll(".segmented__item")];
      const pills = items.map((item) => {
        const itemRect = item.getBoundingClientRect();
        const pill = getComputedStyle(item, "::before");
        return {
          left: itemRect.left + Number.parseFloat(pill.left),
          right: itemRect.right - Number.parseFloat(pill.right),
          height: itemRect.height,
        };
      });
      return {
        outerStart: pills[0].left - trackRect.left,
        interior: pills[1].left - pills[0].right,
        outerEnd: trackRect.right - pills[pills.length - 1].right,
        heights: pills.map((pill) => pill.height),
      };
    }),
  );

  for (const track of tracks) {
    expect(track.outerStart).toBe(3);
    expect(track.interior).toBe(2);
    expect(track.outerEnd).toBe(3);
    expect(track.heights.every((height) => height >= 30)).toBe(true);
  }

  // Phones hide the segments; the header summary takes over the touch target.
  await page.setViewportSize({ width: 390, height: 780 });
  await expect(page.locator(".segmented__item").first()).toBeHidden();
  const phoneHeights = await page
    .locator(".header-filter-summary, .chrome-icon")
    .evaluateAll((items) =>
      items
        .filter((item) => item.getClientRects().length > 0)
        .map((item) => item.getBoundingClientRect().height),
    );
  expect(phoneHeights.length).toBeGreaterThan(0);
  expect(phoneHeights.every((height) => height >= 44)).toBe(true);
});

const headerHeight = (page: Page) =>
  page
    .locator(".app-header")
    .evaluate((header) => header.getBoundingClientRect().height);

test("headers clear the status bar and tint it in standalone", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 780 });
  await openFixture(page, "grid");
  await simulateStatusBar(page, 47);
  await expect.poll(() => headerHeight(page)).toBe(44 + 47);
  await expect
    .poll(
      async () =>
        (await page.locator(".header-filter-summary").boundingBox())?.y,
    )
    .toBeGreaterThanOrEqual(47);

  // iOS tints the status bar from the root background, so it must match the header.
  await activateStandalone(page);
  const chrome = await page
    .locator(".app-header")
    .evaluate((header) => getComputedStyle(header).backgroundColor);
  await expect
    .poll(() =>
      page.evaluate(() => [
        getComputedStyle(document.documentElement).backgroundColor,
        getComputedStyle(document.body).backgroundColor,
      ]),
    )
    .toEqual([chrome, chrome]);

  await simulateStatusBar(page, 0);
  await expect.poll(() => headerHeight(page)).toBe(44);

  await page.setViewportSize({ width: 1024, height: 700 });
  await openFixture(page, "reader");
  await simulateStatusBar(page, 47);
  await expect.poll(() => headerHeight(page)).toBe(56 + 47);

  await page.setViewportSize({ width: 390, height: 780 });
  await openFixture(page, "reader");
  await simulateStatusBar(page, 47, 34);
  await expect.poll(() => headerHeight(page)).toBe(44 + 47);
  expect(await airUnderBar(page)).toBe(16);
  // The toolbar gives back 12px of the home-indicator inset.
  await expect
    .poll(() =>
      page
        .locator(".reader-bottom-actions")
        .evaluate((bar) => bar.getBoundingClientRect().height),
    )
    .toBe(56 + 34 - 12);

  // The phone reader's light bar is page material, so the status bar tint follows it.
  await activateStandalone(page);
  const material = await page
    .locator(".reader")
    .evaluate((reader) => getComputedStyle(reader).backgroundColor);
  await expect
    .poll(() =>
      page.evaluate(() => [
        getComputedStyle(document.documentElement).backgroundColor,
        getComputedStyle(document.body).backgroundColor,
      ]),
    )
    .toEqual([material, material]);

  // The bar clears the strongest part of the iOS edge blur too.
  await expect.poll(() => headerHeight(page)).toBe(44 + 47 + 16);

  // No status bar, no clearance.
  await simulateStatusBar(page, 0, 34);
  await expect.poll(() => headerHeight(page)).toBe(44);
});

// The bars leave 16px under the status blur; the headline gets the same air under the bar.
const airUnderBar = (page: Page) =>
  page.evaluate(() => {
    const bar = document.querySelector(".app-header") as HTMLElement;
    const article = document.querySelector(".reader .article") as HTMLElement;
    const first = [...article.querySelectorAll("*")].find(
      (element) => element.getBoundingClientRect().height > 0,
    ) as HTMLElement;
    return Math.round(
      first.getBoundingClientRect().top - bar.getBoundingClientRect().bottom,
    );
  });

test("phone reader content starts 16px under the nav bar", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 780 });
  await openFixture(page, "reader");
  await page.locator("#reader-last-line").waitFor();
  await expect.poll(() => airUnderBar(page)).toBe(16);

  await simulateStatusBar(page, 47, 34);
  await activateStandalone(page);
  await expect.poll(() => headerHeight(page)).toBe(44 + 47 + 16);
  await expect.poll(() => airUnderBar(page)).toBe(16);
});

test("phone reader title tracks a nav bar that grows while open", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 780 });
  await openFixture(page, "reader");
  await page.locator("#reader-last-line").waitFor();
  await simulateStatusBar(page, 47);
  await expect.poll(() => headerHeight(page)).toBe(44 + 47);

  // Park the headline's bottom edge under the grown bar but below the old 44px one.
  await page.locator(".reader-scroll").evaluate(
    (article, park) => {
      const heading = article.querySelector("h1") as HTMLElement;
      const bottom =
        heading.getBoundingClientRect().bottom -
        article.getBoundingClientRect().top;
      article.scrollTop += bottom - park;
    },
    44 + 47 - 10,
  );
  await expect(page.locator(".app-header")).toHaveAttribute(
    "data-scrolled",
    "",
  );
});

test("reader title overlays the crumb and crossfades with hysteresis", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1544, height: 600 });
  await openFixture(page, "reader");
  await page.locator("#reader-last-line").waitFor();

  // Both widths come from one layout: the title is hidden and shown again
  // inside the read, so a retry measures the same page.
  await expect
    .poll(() =>
      page.locator(".reader-crumb").evaluate((crumb) => {
        const title = document.querySelector<HTMLElement>(".reader-title");
        if (!title) return "no title";
        const withTitle = crumb.getBoundingClientRect().width;
        const display = title.style.display;
        title.style.display = "none";
        const withoutTitle = crumb.getBoundingClientRect().width;
        title.style.display = display;
        return withoutTitle - withTitle;
      }),
    )
    .toBe(0);

  await page.reload();
  await page.locator("#reader-last-line").waitFor();
  const scroll = page.locator(".reader-scroll");
  await scroll.evaluate((element) => {
    element.scrollTop = 181;
  });
  await expect(page.locator(".app-header")).toHaveAttribute(
    "data-scrolled",
    "",
  );
  await expect(page.locator(".reader-crumb")).toHaveAttribute(
    "aria-hidden",
    "true",
  );
  await expect(page.locator(".reader-title")).toHaveAttribute(
    "aria-hidden",
    "false",
  );

  await scroll.evaluate((element) => {
    element.scrollTop = 170;
  });
  await expect(page.locator(".app-header")).toHaveAttribute(
    "data-scrolled",
    "",
  );
  await scroll.evaluate((element) => {
    element.scrollTop = 159;
  });
  await expect(page.locator(".app-header")).not.toHaveAttribute(
    "data-scrolled",
    "",
  );
});

for (const reducedMotion of ["no-preference", "reduce"] as const) {
  test(`reader page keys scroll its article viewport with ${reducedMotion} motion`, async ({
    page,
  }) => {
    await page.emulateMedia({ reducedMotion });
    await page.setViewportSize({ width: 1280, height: 420 });
    await openFixture(page, "reader");
    await page.locator("#reader-last-line").waitFor();

    const scroll = page.locator(".reader-scroll");
    const scrollTop = () => scroll.evaluate((element) => element.scrollTop);
    const { height, maxTop } = await scroll.evaluate((element) => {
      const lineHeight = Number.parseFloat(
        getComputedStyle(element.querySelector(".article-body") as Element)
          .lineHeight,
      );
      const height = Math.round(element.clientHeight - 2 * lineHeight);
      const maxTop = element.scrollHeight - element.clientHeight;
      element.addEventListener("scroll", () => {
        if (
          element.scrollTop > 0 &&
          element.scrollTop < Math.min(height, maxTop)
        )
          element.setAttribute("data-intermediate-scroll", "true");
      });
      return { height, maxTop };
    });
    expect(maxTop).toBeGreaterThan(0);

    await page.keyboard.press("Space");
    await expect.poll(scrollTop).toBe(Math.min(height, maxTop));
    expect(await scroll.getAttribute("data-intermediate-scroll")).toBe(
      reducedMotion === "reduce" ? null : "true",
    );
    const afterSpace = await scrollTop();

    await page.keyboard.press("PageDown");
    await expect.poll(scrollTop).toBe(Math.min(afterSpace + height, maxTop));
    const afterPageDown = await scrollTop();

    await page.keyboard.press("PageUp");
    await expect.poll(scrollTop).toBe(Math.max(0, afterPageDown - height));
    const afterPageUp = await scrollTop();

    await page.keyboard.press("Shift+Space");
    await expect.poll(scrollTop).toBe(Math.max(0, afterPageUp - height));
  });
}

for (const width of [1280, 390]) {
  test(`reader paging preserves the last visible lines at ${width}px`, async ({
    page,
  }) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.setViewportSize({ width, height: 720 });
    await openFixture(page, "reader");
    await page.locator("#reader-last-line").waitFor();
    const scroll = page.locator(".reader-scroll");
    await scroll.evaluate((element) => {
      element.scrollTop = 400;
    });
    // Let the phone toolbar finish collapsing before measuring the reading area.
    await expect(page.locator(".app-header")).toHaveAttribute(
      "data-scrolled",
      "",
    );
    const before = await scroll.evaluate((element) => {
      const viewport = element.getBoundingClientRect();
      const toolbar = document
        .querySelector(".reader-bottom-actions")
        ?.getBoundingClientRect();
      const bottom = toolbar?.height ? toolbar.top : viewport.bottom;
      const body = element.querySelector(".article-body") as Element;
      const range = document.createRange();
      range.selectNodeContents(body);
      const lines = Array.from(range.getClientRects()).filter(
        (rect) =>
          rect.height > 0 &&
          rect.height < 50 &&
          rect.bottom <= bottom &&
          rect.top >= viewport.top,
      );
      const last = lines.at(-1);
      if (!last) throw new Error("Expected visible article text");
      return {
        scrollTop: element.scrollTop,
        lineTop: last.top,
        lineBottom: last.bottom,
      };
    });
    await page.keyboard.press("Space");
    const after = await scroll.evaluate((element) => {
      const viewport = element.getBoundingClientRect();
      const header = document
        .querySelector(".app-header")
        ?.getBoundingClientRect();
      return {
        scrollTop: element.scrollTop,
        top: Math.max(viewport.top, header?.bottom ?? viewport.top),
      };
    });
    const delta = after.scrollTop - before.scrollTop;
    expect(delta).toBeGreaterThan(0);
    expect(before.lineTop - delta).toBeGreaterThanOrEqual(after.top);
    expect(before.lineBottom - delta).toBeLessThan(after.top + 110);
  });
}

for (const width of [1280, 390]) {
  test(`reader page keys stop at the content boundaries at ${width}px`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 420 });
    await openFixture(page, "reader");
    await page.locator("#reader-last-line").waitFor();
    const scroll = page.locator(".reader-scroll");
    const maxTop = await settledScrollExtent(scroll);
    await scroll.evaluate((element, maxTop) => {
      element.scrollTop = maxTop - 40;
      for (const method of ["scrollBy", "scrollTo"] as const) {
        element[method] = new Proxy(element[method], {
          apply(target, thisArg, args) {
            const top =
              typeof args[0] === "number" ? args[1] : (args[0]?.top ?? 0);
            const destination =
              method === "scrollBy" ? element.scrollTop + top : top;
            element.setAttribute(
              "data-scroll-destination",
              String(destination),
            );
            element.setAttribute(
              "data-scroll-requests",
              String(Number(element.getAttribute("data-scroll-requests")) + 1),
            );
            return Reflect.apply(target, thisArg, args);
          },
        });
      }
    }, maxTop);
    await page.keyboard.press("Space");
    await expect
      .poll(() => scroll.evaluate((element) => element.scrollTop))
      .toBe(maxTop);
    await expect(scroll).toHaveAttribute(
      "data-scroll-destination",
      String(maxTop),
    );
    const downRequests = await scroll.getAttribute("data-scroll-requests");
    for (const key of ["Space", "Space", "PageDown"])
      await page.keyboard.press(key);
    await expect(scroll).toHaveAttribute(
      "data-scroll-requests",
      downRequests as string,
    );
    await expect
      .poll(() => scroll.evaluate((element) => element.scrollTop))
      .toBe(maxTop);
    await expect(page.locator("#reader-last-line")).toBeInViewport();
    await expect(scroll).toHaveCSS("overscroll-behavior-y", "none");

    await scroll.evaluate((element) => {
      element.scrollTop = 40;
    });
    await page.keyboard.press("Shift+Space");
    await expect
      .poll(() => scroll.evaluate((element) => element.scrollTop))
      .toBe(0);
    await expect(scroll).toHaveAttribute("data-scroll-destination", "0");
    const upRequests = await scroll.getAttribute("data-scroll-requests");
    for (const key of ["Shift+Space", "PageUp"]) await page.keyboard.press(key);
    await expect(scroll).toHaveAttribute(
      "data-scroll-requests",
      upRequests as string,
    );
  });
}

test("reader judgments preserve article scroll and do not refetch its body", async ({
  page,
}) => {
  let bodyRequests = 0;
  page.on("request", (request) => {
    if (new URL(request.url()).pathname === "/e2e/reader-body.html") {
      bodyRequests++;
    }
  });

  await openFixture(page, "reader");
  await page.locator("#reader-last-line").waitFor();

  const scroll = page.locator(".reader-scroll");
  const actions = page.locator(".chrome-group--judge button");
  for (const [index, label] of ["boost", "bury", "keep"].entries()) {
    const before = await scroll.evaluate((element) => {
      element.scrollTop = Math.min(
        300,
        element.scrollHeight - element.clientHeight,
      );
      return element.scrollTop;
    });
    expect(before).toBeGreaterThan(0);

    const anchorTop = await page
      .locator("#reader-last-line")
      .evaluate((element) => element.getBoundingClientRect().top);
    const action = actions.nth(index);
    await expect(action).toContainText(label);
    await action.click();
    await expect(action).toHaveAttribute("aria-pressed", "true");
    await expect
      .poll(() =>
        page
          .locator("#reader-last-line")
          .evaluate(
            (element, originalTop) =>
              Math.abs(element.getBoundingClientRect().top - originalTop),
            anchorTop,
          ),
      )
      .toBeLessThan(1);
  }

  expect(bodyRequests).toBe(1);
});

test("responsive chrome visibility, semantics, and overflow stay valid", async ({
  page,
}) => {
  for (const [view, width] of [
    ["grid", 1544],
    ["reader", 1544],
    ["grid", phoneViewportMaxWidth],
    ["reader", phoneViewportMaxWidth],
    ["grid", 390],
    ["reader", 390],
  ] as const) {
    await page.setViewportSize({ width, height: 780 });
    await openFixture(page, view);
    await expect
      .poll(() => page.evaluate(() => document.documentElement.scrollWidth))
      .toBeLessThanOrEqual(width);
    expect(await page.locator(".app-header [hidden]").count()).toBe(0);
    expect(await page.locator('.app-header [role="tab"]').count()).toBe(0);
    expect(await page.locator('.app-header [role="tablist"]').count()).toBe(0);
    expect(await page.locator(".app-header [aria-selected]").count()).toBe(0);
    expect(await page.locator(".chrome-group .chrome-divider").count()).toBe(0);

    const geometry = await page.evaluate(() => {
      const header = document.querySelector(".app-header");
      const mark = document.querySelector(".app-header__brand svg");
      if (!header || !mark)
        throw new Error("Shared header geometry is missing");
      const controls = [
        ...header.querySelectorAll(
          ".segmented__item, .chrome-btn, .chrome-icon, .reader-back",
        ),
      ].filter((element) => element.getClientRects().length > 0);
      return {
        header: header.getBoundingClientRect(),
        mark: mark.getBoundingClientRect(),
        controls: controls.map((element) => element.getBoundingClientRect()),
      };
    });
    const phoneReader = view === "reader" && width < phoneViewportMaxWidth;
    expect(geometry.header.height).toBe(
      phoneReader || width < smallPhoneMaxWidth ? 44 : 56,
    );
    if (width >= smallPhoneMaxWidth && !phoneReader) {
      expect(geometry.mark.x).toBe(20);
      expect(geometry.mark.y).toBe(18);
    } else {
      expect(geometry.mark.width).toBe(0);
      expect(geometry.mark.height).toBe(0);
    }
    expect(
      geometry.controls.every((control) =>
        width < smallPhoneMaxWidth || phoneReader
          ? control.height >= 44
          : control.height >= 30,
      ),
    ).toBe(true);
  }

  await page.setViewportSize({ width: 1544, height: 780 });
  await openFixture(page, "grid");
  await expect(page.locator(".header-filter-summary")).toBeHidden();
  await openFixture(page, "reader");
  await expect(page.locator(".chrome-overflow")).toBeHidden();

  await page.setViewportSize({ width: phoneViewportMaxWidth - 1, height: 780 });
  await openFixture(page, "reader");
  await expect(page.locator(".chrome-overflow")).toBeHidden();
  await expect(page.locator(".reader-slot__text")).toBeVisible();

  await page.setViewportSize({ width: phoneViewportMaxWidth, height: 780 });
  await openFixture(page, "reader");
  await expect(
    page.locator(".chrome-group--judge .chrome-btn__label").first(),
  ).toBeHidden();
  await expect(
    page.locator(".chrome-group--judge .chrome-btn__label").last(),
  ).toBeHidden();
  await expect(page.locator(".reader-slot__text")).toBeVisible();

  await page.setViewportSize({ width: 390, height: 780 });
  await openFixture(page, "grid");
  await expect(page.locator(".header-filter-summary")).toBeVisible();
  await expect(page.locator(".header-segments")).toBeHidden();
});

// A phone article ends on a hairline and Next, or the end of the grid, inside
// the article's measure and clear of the toolbar (#120, R15).
for (const width of [320, phoneViewportMaxWidth - 1]) {
  for (const last of [false, true]) {
    test(`phone article ends on a hairline and ${last ? "the end" : "Next"} at ${width}px`, async ({
      page,
    }) => {
      await page.setViewportSize({ width, height: 640 });
      await page.goto(
        `/e2e/header-fixture.html?view=reader${last ? "&last=1" : ""}`,
      );
      await page.locator("#reader-last-line").waitFor();
      const end = page.locator(".article-next");
      const button = end.getByRole("button");
      await expect(button).toHaveText(
        last ? "You’re at the end" : "Continue to the next item",
      );
      await expect(button).toBeEnabled({ enabled: !last });
      await page.locator(".reader-scroll").evaluate((element) => {
        element.scrollTop = element.scrollHeight;
      });
      await expect
        .poll(() =>
          end.evaluate((footer) => {
            const box = footer.getBoundingClientRect();
            const article = footer.closest(".article");
            const toolbar = document.querySelector(".reader-bottom-actions");
            if (!article || !toolbar) return "missing article or toolbar";
            const style = getComputedStyle(article);
            const left =
              article.getBoundingClientRect().left +
              Number.parseFloat(style.paddingLeft);
            const right =
              article.getBoundingClientRect().right -
              Number.parseFloat(style.paddingRight);
            const parts = [...footer.querySelectorAll("*")].map((part) =>
              part.getBoundingClientRect(),
            );
            return {
              hairline:
                getComputedStyle(footer).borderTopStyle === "solid" &&
                Number.parseFloat(getComputedStyle(footer).borderTopWidth) > 0,
              inMeasure: [box, ...parts].every(
                (part) => part.left >= left - 0.5 && part.right <= right + 0.5,
              ),
              clearsToolbar:
                box.height > 0 &&
                box.bottom <= toolbar.getBoundingClientRect().top,
            };
          }),
        )
        .toEqual({ hairline: true, inMeasure: true, clearsToolbar: true });
    });
  }
}

// With a Destination the phone toolbar holds seven actions, all on screen at
// 320px, and Back is drawn apart from Previous (#120, R7).
test("phone reader toolbar fits Send at 320px, and Back is not Previous", async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 640 });
  await page.goto("/e2e/header-fixture.html?view=reader&send=1");
  const actions = page.locator(".reader-bottom-actions button");
  await expect(actions).toHaveCount(7);
  await expect
    .poll(() =>
      actions.evaluateAll((buttons) => {
        const boxes = buttons.map((button) => ({
          name: button.getAttribute("aria-label"),
          box: button.getBoundingClientRect(),
        }));
        const errors: string[] = [];
        for (const [index, { name, box }] of boxes.entries()) {
          if (box.left < -0.5 || box.right > window.innerWidth + 0.5)
            errors.push(`${name} off screen at ${box.left}-${box.right}`);
          if (box.width < 44 || box.height < 44)
            errors.push(`${name} is ${box.width}x${box.height}`);
          const next = boxes[index + 1];
          if (next && next.box.left < box.right - 0.5)
            errors.push(`${name} | ${next.name}`);
        }
        return errors;
      }),
    )
    .toEqual([]);
  await expect
    .poll(() =>
      page.evaluate(() => {
        const glyph = (selector: string) =>
          document.querySelector(`${selector} svg`)?.innerHTML;
        const back = glyph(".reader-back");
        return {
          drawn: !!back,
          previous:
            back ===
            glyph('.reader-bottom-actions [aria-label="Previous item"]'),
        };
      }),
    )
    .toEqual({ drawn: true, previous: false });
});

test("phone reader exposes six native actions and clears the final line", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 780 });
  await openFixture(page, "reader");
  await page.locator("#reader-last-line").waitFor();

  const actions = page.locator(".reader-bottom-actions button");
  await expect(actions).toHaveCount(6);
  expect(
    await actions.evaluateAll((buttons) =>
      buttons.map((button) => button.getAttribute("aria-label")),
    ),
  ).toEqual([
    "Boost (+)",
    "Bury (−)",
    "Keep",
    "More actions",
    "Previous item",
    "Next item",
  ]);
  const heights = await actions.evaluateAll((buttons) =>
    buttons.map((button) => button.getBoundingClientRect().height),
  );
  expect(heights.every((height) => height >= 44)).toBe(true);
  await expect(page.locator(".reader-bottom-actions")).toHaveText("");

  const bar = page.locator(".reader-bottom-actions");
  const more = actions.nth(3);
  await page.locator(".reader-scroll").evaluate((element) => {
    element.scrollTop = Math.min(
      180,
      element.scrollHeight - element.clientHeight - 1,
    );
  });
  await expect(bar).toHaveClass(/collapsed/);
  await more.click();
  await expect(bar).not.toHaveClass(/collapsed/);
  await expect(page.locator(".reader-action-sheet")).toBeHidden();

  await more.click();
  const sheet = page.locator(".reader-action-sheet");
  await expect(sheet).toBeVisible();
  await expect(sheet.locator("button").first()).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(sheet).toBeHidden();
  await expect(more).toBeFocused();

  await page.locator(".reader-scroll").evaluate((element) => {
    element.scrollTop = element.scrollHeight;
  });
  const clearance = await page.evaluate(() => {
    const lastLine = document.querySelector("#reader-last-line");
    const actionBar = document.querySelector(".reader-bottom-actions");
    if (!lastLine || !actionBar)
      throw new Error("Phone reader fixture is incomplete");
    return (
      actionBar.getBoundingClientRect().top -
      lastLine.getBoundingClientRect().bottom
    );
  });
  expect(clearance).toBeGreaterThanOrEqual(0);
});

for (const width of [phoneViewportMaxWidth, compactHeaderMaxWidth, 900, 1024]) {
  test(`grid controls stay inside the header at ${width}px`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 900 });
    await openFixture(page, "grid", "loaded");
    const bounds = await page.locator(".app-header").evaluate((header) =>
      [...header.querySelectorAll("button, a")]
        .filter(
          (element) =>
            element.getClientRects().length &&
            getComputedStyle(element).visibility !== "hidden",
        )
        .map((element) => ({
          label: element.getAttribute("aria-label") || element.textContent,
          left: element.getBoundingClientRect().left,
          right: element.getBoundingClientRect().right,
        })),
    );
    for (const control of bounds) {
      expect(control.left, control.label || "control").toBeGreaterThanOrEqual(
        20,
      );
      expect(control.right, control.label || "control").toBeLessThanOrEqual(
        width - 20,
      );
    }
    await expect(page.locator(".header-filter-summary")).toBeVisible({
      visible: width < compactHeaderMaxWidth,
    });
  });
}

for (const width of [390, smallPhoneMaxWidth - 1, compactHeaderMaxWidth - 1]) {
  test(`the filter summary is the one raised trailing control at ${width}px`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 900 });
    await openFixture(page, "grid", "loaded");
    const material = (selector: string) =>
      page.locator(`.app-header ${selector}`).evaluate((element) => {
        const style = getComputedStyle(element);
        return { background: style.backgroundColor, shadow: style.boxShadow };
      });
    const bare = { background: "rgba(0, 0, 0, 0)", shadow: "none" };
    expect(await material(".header-filter-summary")).not.toMatchObject({
      background: bare.background,
    });
    expect(await material(".search-trigger")).toEqual(bare);
    if (width < smallPhoneMaxWidth)
      expect(await material(".grid-overflow-trigger")).toEqual(bare);
  });
}

test.describe("touch text fields", () => {
  test.use({
    viewport: { width: 390, height: 780 },
    hasTouch: true,
    isMobile: true,
  });

  test("stay at 16px or larger so iOS never zooms on focus", async ({
    page,
  }) => {
    await openFixture(page, "grid");
    const sizes = await page.evaluate(() => {
      const host = document.createElement("div");
      host.innerHTML = `
        <div class="app-header">
          <div class="tag-combobox"><span>#</span><input data-field="tag filter" /></div>
          <div class="search-field"><input type="search" data-field="search" /></div>
        </div>
        <div class="feed-search"><input data-field="feed search" /></div>
        <div class="feed-sort"><select data-field="feed sort"><option>a</option></select></div>
        <div class="tag-editor"><input data-field="tag editor" /></div>
        <label class="drawer-field"><input data-field="drawer" /></label>`;
      document.body.append(host);
      return Object.fromEntries(
        [...host.querySelectorAll<HTMLElement>("[data-field]")].map((field) => [
          field.dataset.field,
          Number.parseFloat(getComputedStyle(field).fontSize),
        ]),
      );
    });
    for (const [field, size] of Object.entries(sizes))
      expect(size, field).toBeGreaterThanOrEqual(16);
  });
});

test("phone floating controls drop by the standalone viewport gap", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 780 });
  await openFixture(page, "grid");
  // Stand in for WebKit bug 301994: the layout viewport ends 62px above the screen.
  // The Feed removal Undo rides in the notice stack (#161).
  await page.addStyleTag({ content: ":root { --viewport-gap: 62px; }" });
  const bottoms = await page.evaluate(() =>
    Object.fromEntries(
      ["notice-stack", "new-items-pill"].map((name) => {
        const probe = document.createElement("div");
        probe.className = name;
        document.body.append(probe);
        const bottom = getComputedStyle(probe).bottom;
        probe.remove();
        return [name, bottom];
      }),
    ),
  );
  expect(bottoms).toEqual({
    "notice-stack": `${12 - 62}px`,
    "new-items-pill": `${3 - 62}px`,
  });
});

/** The server's longest allowed Tag: 32 characters. */
const longestTag = "infrastructure-and-observability";

/** The whole app over two tagged Feeds, one carrying the longest allowed Tag,
 * scoped to `tag` when one is given. */
async function openTaggedGrid(page: Page, tag = "") {
  await page.addInitScript(() => localStorage.setItem("sema.signed-in", "1"));
  await page.route("**/api/**", async (route) => {
    const url = new URL(route.request().url());
    if (!url.pathname.startsWith("/api/")) {
      await route.continue();
      return;
    }
    if (route.request().method() !== "GET")
      await route.fulfill({ status: 204 });
    else if (url.pathname === "/api/me")
      await route.fulfill({
        json: {
          profile: {
            email: "reader@example.com",
            order_pref: "interest",
            tag_pref: tag,
            heart_count: 0,
          },
          heart_count: 0,
          signal_count: 0,
          model: {
            explicit_count: 0,
            liked_count: 0,
            disliked_count: 0,
            implicit_count: 0,
          },
        },
      });
    else if (url.pathname === "/api/feeds")
      await route.fulfill({
        json: {
          feeds: [
            {
              feed_id: "daily",
              title: "Daily",
              url: "https://example.com/feed",
              tags: [longestTag, "design"],
            },
            {
              feed_id: "other",
              title: "Other",
              url: "https://example.org/feed",
              tags: ["design"],
            },
          ],
        },
      });
    else if (url.pathname === "/api/feeds/counts")
      await route.fulfill({
        json: {
          feeds: {
            daily: { all: 1200, unread: 24 },
            other: { all: 4, unread: 6 },
          },
        },
      });
    else if (url.pathname === "/api/stories")
      await route.fulfill({ json: { stories: [] } });
    else if (url.pathname === "/api/items")
      await route.fulfill({
        json: {
          items: [
            {
              item_id: "one",
              feed_id: "daily",
              feed_title: "Daily",
              url: "https://example.com/one",
              title: "One",
              summary: "Summary of one",
              published_ts: "2026-09-01T12:00:00Z",
              fetched_ts: "2026-09-01T12:00:00Z",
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
      });
    else await route.fulfill({ json: {} });
  });
  await page.goto("/");
  await expect(page.locator('[data-item-id="one"]')).toBeVisible();
}

/** Opens the Scope picker by tapping the Tag strip's hash chip. */
async function openPhonePicker(page: Page) {
  await page.locator(".tag-strip__chip--hash").tap();
  await expect(page.getByRole("combobox")).toBeFocused();
  await expect(page.getByRole("option").first()).toBeVisible();
}

test.describe("the phone Scope picker", () => {
  test.use({ hasTouch: true });

  for (const width of [320, smallPhoneMaxWidth - 1]) {
    test(`fills the header row and fits a finger at ${width}px`, async ({
      page,
    }) => {
      await page.setViewportSize({ width, height: 780 });
      await openTaggedGrid(page);
      await openPhonePicker(page);
      const header = page.locator(".app-header");
      const field = page.locator(".tag-combobox");
      const row = await header.evaluate((element) => {
        const style = getComputedStyle(element);
        const box = element.getBoundingClientRect();
        return {
          left: box.left + Number.parseFloat(style.paddingLeft),
          right: box.right - Number.parseFloat(style.paddingRight),
        };
      });
      // The field spans the header's content box: nothing else shares the row.
      await expect
        .poll(() =>
          field.evaluate((element) => {
            const box = element.getBoundingClientRect();
            return { left: box.left, right: box.right };
          }),
        )
        .toEqual(row);
      await expect(header.locator(".header-tools")).toBeHidden();
      await expect(page.getByRole("button", { name: "More" })).toBeHidden();

      await expect
        .poll(() =>
          field.evaluate((element) => element.getBoundingClientRect().height),
        )
        .toBeGreaterThanOrEqual(44);
      const options = page.getByRole("option");
      // Both Tags and both Feeds, whatever else the picker offers.
      await expect.poll(() => options.count()).toBeGreaterThanOrEqual(4);
      await expect
        .poll(() =>
          options.evaluateAll((elements) =>
            Math.min(
              ...elements.map(
                (element) => element.getBoundingClientRect().height,
              ),
            ),
          ),
        )
        .toBeGreaterThanOrEqual(44);
    });

    test(`keeps the longest Tag on one line at ${width}px`, async ({
      page,
    }) => {
      await page.setViewportSize({ width, height: 780 });
      await openTaggedGrid(page);
      await openPhonePicker(page);
      const option = page.getByRole("option", {
        name: new RegExp(longestTag),
      });
      await expect(option).toBeVisible();
      await expect
        .poll(() =>
          option.evaluate((element) => {
            const name = element.querySelector("span");
            if (!name) return undefined;
            const range = document.createRange();
            range.selectNodeContents(name);
            const lines = new Set(
              [...range.getClientRects()].map((rect) => Math.round(rect.top)),
            );
            const own = element.getBoundingClientRect();
            const label = name.getBoundingClientRect();
            const next = element.nextElementSibling?.getBoundingClientRect();
            return {
              lines: lines.size,
              ellipsis: getComputedStyle(name).textOverflow === "ellipsis",
              cut: name.scrollWidth > name.clientWidth,
              insideRow: label.top >= own.top && label.bottom <= own.bottom,
              clearOfNext: !next || own.bottom <= next.top,
            };
          }),
        )
        .toEqual({
          lines: 1,
          ellipsis: true,
          // At 320px the row is too short for all 32 characters, so the ellipsis shows.
          cut: width === 320,
          insideRow: true,
          clearOfNext: true,
        });
    });
  }

  test(`keeps its current layout at ${smallPhoneMaxWidth}px`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: smallPhoneMaxWidth, height: 780 });
    await openTaggedGrid(page);
    await openPhonePicker(page);
    await expect
      .poll(() =>
        page.locator(".tag-combobox").evaluate((element) => {
          const box = element.getBoundingClientRect();
          return { width: box.width, height: box.height };
        }),
      )
      .toEqual({ width: 284, height: 30 });
    await expect
      .poll(() =>
        page
          .getByRole("option")
          .evaluateAll((elements) => [
            ...new Set(
              elements.map((element) => element.getBoundingClientRect().height),
            ),
          ]),
      )
      .toEqual([32]);
    await expect(page.locator(".app-header .header-tools")).toBeVisible();
  });
});

/** Each control's drawn size, and its touch target: the run of whole pixels
 * through the control's centre, across and down, where a tap lands on it, so a
 * neighbour's target that covers part of it counts against it. The target is
 * "finger-sized" when both runs reach 44px and its corners land on it too. */
async function touchTargets(controls: Record<string, Locator>) {
  const entries = await Promise.all(
    Object.entries(controls).map(async ([name, control]) => [
      name,
      await control.evaluate((element) => {
        const box = element.getBoundingClientRect();
        const x = Math.floor(box.left + box.width / 2);
        const y = Math.floor(box.top + box.height / 2);
        const lands = (px: number, py: number) => {
          const hit = document.elementFromPoint(px, py);
          return Boolean(hit && element.contains(hit));
        };
        const reach = (dx: number, dy: number) => {
          if (!lands(x, y)) return -1;
          let step = 0;
          while (step < 60 && lands(x + dx * (step + 1), y + dy * (step + 1)))
            step += 1;
          return step;
        };
        const [left, right, up, down] = [
          reach(-1, 0),
          reach(1, 0),
          reach(0, -1),
          reach(0, 1),
        ];
        const across = left + right + 1;
        const tall = up + down + 1;
        const corners = [
          [x - left, y - up],
          [x + right, y - up],
          [x - left, y + down],
          [x + right, y + down],
        ].every(([px, py]) => lands(px, py));
        return {
          width: box.width,
          height: box.height,
          target:
            across >= 44 && tall >= 44 && corners
              ? "finger-sized"
              : `${across}x${tall}${corners ? "" : ", corners missed"}`,
        };
      }),
    ]),
  );
  return Object.fromEntries(entries);
}

/** A 44px target around a control drawn `height` tall, and `width` wide when given. */
const fingerSized = (height: unknown, width?: number) => ({
  width: width ?? expect.any(Number),
  height,
  target: "finger-sized",
});

test.describe("header controls under a coarse pointer", () => {
  test.use({ hasTouch: true });

  for (const width of [
    smallPhoneMaxWidth,
    phoneViewportMaxWidth - 1,
    compactHeaderMaxWidth - 1,
  ]) {
    test(`take a 44px touch target at their own size at ${width}px`, async ({
      page,
    }) => {
      await page.setViewportSize({ width, height: 780 });
      await openTaggedGrid(page, "design");
      await expect
        .poll(() =>
          page.evaluate(() => matchMedia("(pointer: coarse)").matches),
        )
        .toBe(true);
      const header = page.locator(".app-header");
      // The header's fit may move the theme toggle, Archive and Feeds &
      // settings into More (#196), so each control is checked where it shows.
      const controls = {
        search: header.getByRole("button", { name: "Search", exact: true }),
        archive: header
          .getByRole("button", { name: "Archive", exact: true })
          .and(header.locator(".header-icon-button")),
        theme: header.getByRole("button", { name: /^Theme:/ }),
        settings: header.getByRole("button", { name: "Feeds & settings" }),
        more: header.getByRole("button", { name: "More" }),
        clearScope: header.getByRole("button", { name: "Show all feeds" }),
        chip: header.locator(".tag-chip-body"),
        summary: header.locator(".header-filter-summary"),
      };
      const drawn: Record<keyof typeof controls, unknown> = {
        search: fingerSized(30, 30),
        archive: fingerSized(30, 30),
        theme: fingerSized(30, 30),
        settings: fingerSized(30, 30),
        more: fingerSized(30, 30),
        clearScope: fingerSized(32, 32),
        chip: fingerSized(32),
        summary: fingerSized(30),
      };
      await expect(async () => {
        const shown: Partial<Record<keyof typeof controls, Locator>> = {};
        for (const [name, control] of Object.entries(controls) as [
          keyof typeof controls,
          Locator,
        ][])
          if (await control.isVisible()) shown[name] = control;
        const names = Object.keys(shown) as (keyof typeof controls)[];
        // Search and the Scope's controls never leave; More shows once
        // anything has moved into it.
        expect(
          ["search", "clearScope", "chip", "summary"].filter(
            (name) => !(name in shown),
          ),
        ).toEqual([]);
        expect("more" in shown).toBe(
          !["archive", "theme", "settings"].every((name) => name in shown),
        );
        expect(await touchTargets(shown as Record<string, Locator>)).toEqual(
          Object.fromEntries(names.map((name) => [name, drawn[name]])),
        );
      }).toPass({ timeout: 5000 });
    });
  }

  // At 430px and below the icons are drawn 44px, but the split Scope chip
  // stays 32px tall and its × 26px wide, so the × reaches 44px over its own
  // chip's body, which stays finger-sized beside it.
  for (const width of [320, smallPhoneMaxWidth - 1]) {
    test(`take a 44px touch target with a Scope set at ${width}px`, async ({
      page,
    }) => {
      await page.setViewportSize({ width, height: 780 });
      await openTaggedGrid(page, "design");
      const header = page.locator(".app-header");
      await expect
        .poll(() =>
          touchTargets({
            search: header.getByRole("button", { name: "Search", exact: true }),
            more: header.getByRole("button", { name: "More", exact: true }),
            clearScope: header.getByRole("button", { name: "Show all feeds" }),
            chip: header.locator(".tag-chip-body"),
          }),
        )
        .toEqual({
          search: fingerSized(44, 44),
          more: fingerSized(44, 44),
          clearScope: fingerSized(32, 26),
          chip: fingerSized(32),
        });
    });
  }

  for (const tag of ["design", ""]) {
    test(`take a 44px touch target at their own size on a desktop header${tag ? " with a Scope set" : ""}`, async ({
      page,
    }) => {
      await page.setViewportSize({ width: 1280, height: 800 });
      await openTaggedGrid(page, tag);
      const header = page.locator(".app-header");
      const radios = await header.getByRole("radio").all();
      expect(radios).toHaveLength(5);
      const controls: Record<string, Locator> = {
        search: header.getByRole("button", { name: "Search", exact: true }),
        archive: header.getByRole("button", { name: "Archive", exact: true }),
        theme: header.getByRole("button", { name: /^Theme:/ }),
        settings: header.getByRole("button", { name: "Feeds & settings" }),
        unread: header.getByRole("switch", { name: "Unread" }),
      };
      const expected: Record<string, unknown> = {
        search: fingerSized(30, 30),
        archive: fingerSized(30, 30),
        theme: fingerSized(30, 30),
        settings: fingerSized(30, 30),
        unread: fingerSized(30),
      };
      for (const [index, radio] of radios.entries()) {
        controls[`segment ${index}`] = radio;
        expected[`segment ${index}`] = fingerSized(30);
      }
      if (tag) {
        // The Scope chip's two parts: its body and its clearing × (#107).
        controls.chip = header.locator(".tag-chip-body");
        expected.chip = fingerSized(30);
        controls.clearScope = header.getByRole("button", {
          name: "Show all feeds",
          exact: true,
        });
        expected.clearScope = fingerSized(30, 32);
      } else {
        controls.scope = header.locator(".tag-trigger");
        expected.scope = fingerSized(30, 30);
      }
      await expect.poll(() => touchTargets(controls)).toEqual(expected);
    });
  }

  // Every reader header control, at each step the header gives up space in,
  // takes a 44px target at its drawn size; the feed name is bare text, so its
  // own box is the target (#120, R11).
  for (const params of ["send=1", "send=1&expiring=1"]) {
    for (const width of [
      phoneViewportMaxWidth,
      compactHeaderMaxWidth - 1,
      compactHeaderMaxWidth,
      wideReaderMinWidth - 1,
      wideReaderMinWidth,
      1280,
    ]) {
      test(`take a 44px touch target at their own size on the reader header at ${width}px with ${params}`, async ({
        page,
      }) => {
        await page.setViewportSize({ width, height: 800 });
        await page.goto(
          `/e2e/header-fixture.html?view=reader&font=loaded&${params}`,
        );
        const header = page.locator(".app-header--reader");
        await expect(header.locator(".reader-feed-filter")).toBeVisible();
        const all = await header
          .locator(":is(button, a):not(.app-header__brand)")
          .all();
        const controls: Record<string, Locator> = {};
        for (const control of all) {
          if (!(await control.isVisible())) continue;
          const name =
            (await control.getAttribute("aria-label")) ??
            (await control.textContent()) ??
            "";
          controls[name] = control;
        }
        expect(Object.keys(controls)).toEqual(
          expect.arrayContaining([
            "Back to grid",
            "Scope to top scoring links",
            "Keep",
            "Send to reading list",
            "Next item",
          ]),
        );
        const expected = Object.fromEntries(
          Object.keys(controls).map((name) => [
            name,
            name.startsWith("Scope to") ? fingerSized(44) : fingerSized(30),
          ]),
        );
        await expect.poll(() => touchTargets(controls)).toEqual(expected);
        // The wider spacing still gives up space in order.
        await expect
          .poll(async () =>
            headerYieldErrors(
              await readerHeaderFit(page),
              params.includes("expiring"),
            ),
          )
          .toEqual([]);
      });
    }
  }
});

/** Whether the wordmark ends before the first visible control after the brand
 * slot, how far past the slot's end that control starts, and which visible
 * controls overlap one another, spill out of their own box or run past the
 * header's content box. An open Search field counts as one control. */
function headerRow(page: Page) {
  return page.locator(".app-header").evaluate((header) => {
    const slot = header.querySelector(":scope > .tooltip-wrap:first-child");
    const wordmark = slot?.querySelector(".app-header__brand > span");
    if (!slot || !wordmark) return undefined;
    const controls = [
      ...header.querySelectorAll("button, input, a, .search-field"),
    ]
      .filter(
        (control) =>
          !slot.contains(control) && !control.matches(".search-field *"),
      )
      .map((control) => ({
        name: control.getAttribute("aria-label") ?? control.textContent?.trim(),
        box: control.getBoundingClientRect(),
        spills: [...control.querySelectorAll("*")].some((part) => {
          const own = control.getBoundingClientRect();
          const box = part.getBoundingClientRect();
          return (
            box.width > 0 &&
            (box.left < own.left - 0.5 || box.right > own.right + 0.5)
          );
        }),
        hidden: getComputedStyle(control).visibility === "hidden",
      }))
      .filter(({ box, hidden }) => box.width > 0 && box.height > 0 && !hidden);
    const next = Math.min(...controls.map(({ box }) => box.left));
    const style = getComputedStyle(header);
    const end =
      header.getBoundingClientRect().right -
      Number.parseFloat(style.paddingRight);
    const overlaps: string[] = [];
    for (const [index, a] of controls.entries()) {
      if (a.box.right > end + 0.5) overlaps.push(`${a.name} | header end`);
      if (a.spills) overlaps.push(`${a.name} | its own box`);
      for (const b of controls.slice(index + 1))
        if (
          Math.min(a.box.right, b.box.right) -
            Math.max(a.box.left, b.box.left) >
          0.5
        )
          overlaps.push(`${a.name} | ${b.name}`);
    }
    return {
      wordmark: next - wordmark.getBoundingClientRect().right > 0,
      slot: next - slot.getBoundingClientRect().right,
      overlaps,
    };
  });
}

for (const touch of [false, true]) {
  test.describe(`the wordmark${touch ? " under a coarse pointer" : ""}`, () => {
    test.use({ hasTouch: touch });

    for (const width of [
      smallPhoneMaxWidth,
      phoneViewportMaxWidth - 1,
      phoneViewportMaxWidth,
      compactHeaderMaxWidth - 1,
    ]) {
      test(`ends before the next control, which overlaps no other, with a Scope set and with Search open at ${width}px`, async ({
        page,
      }) => {
        await page.setViewportSize({ width, height: 780 });
        await openTaggedGrid(page, longestTag);
        const header = page.locator(".app-header");
        await expect(
          header.getByRole("button", { name: "Show all feeds" }),
        ).toBeVisible();
        // The brand-to-next gap, from the brand slot's end.
        const clear = { wordmark: true, slot: 24, overlaps: [] };
        await expect.poll(() => headerRow(page)).toEqual(clear);

        await header
          .getByRole("button", { name: "Search", exact: true })
          .click();
        await expect(
          header.getByRole("searchbox", { name: "Search live and Kept Items" }),
        ).toBeFocused();
        await expect.poll(() => headerRow(page)).toEqual(clear);
      });
    }
  });
}

/** The user-select and -webkit-touch-callout values in force on a surface and
 * on each control inside it. */
function selectionOf(surface: Locator) {
  return surface.evaluate((element) =>
    [element, ...element.querySelectorAll("button, a")].map((part) => {
      const style = getComputedStyle(part);
      return [
        style.userSelect || style.webkitUserSelect,
        style.getPropertyValue("-webkit-touch-callout") || "unsupported",
      ].join(" ");
    }),
  );
}

test.describe("a long press on a phone", () => {
  test.use({ hasTouch: true });

  test("selects nothing in the header, the Tag strip or the More sheet", async ({
    page,
  }) => {
    await page.setViewportSize({ width: smallPhoneMaxWidth - 1, height: 780 });
    await openTaggedGrid(page);
    const header = page.locator(".app-header");
    const strip = page.locator(".tag-strip");
    await expect(strip).toBeVisible();
    await header.getByRole("button", { name: "More" }).tap();
    const more = page.getByRole("dialog", { name: "More options" });
    await expect(more).toBeVisible();
    for (const surface of [header, strip, more]) {
      const values = await selectionOf(surface);
      expect(values.length).toBeGreaterThan(1);
      // Chromium ignores -webkit-touch-callout, so where it reads it at all it must be none.
      expect(new Set(values)).toEqual(
        new Set(
          values.some((value) => value.endsWith("unsupported"))
            ? ["none unsupported"]
            : ["none none"],
        ),
      );
    }
  });

  test("still selects the reader's text", async ({ page }) => {
    await openFixture(page, "reader");
    const line = page.locator("#reader-last-line");
    await line.scrollIntoViewIfNeeded();
    await line.click({ clickCount: 3 });
    await expect
      .poll(() => page.evaluate(() => getSelection()?.toString().trim()))
      .toBe((await line.textContent())?.trim());
    await expect
      .poll(async () => (await selectionOf(page.locator(".app-header")))[0])
      .toMatch(/^none /);
  });
});
