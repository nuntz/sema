import { expect, test } from "./test";

for (const { outcome, width } of [
  { outcome: "loaded", width: 1280 },
  { outcome: "loaded", width: 390 },
  { outcome: "failed", width: 1280 },
  { outcome: "navigated", width: 1280 },
] as const) {
  test(`reader displays its final image once: ${outcome} at ${width}px`, async ({
    page,
  }, testInfo) => {
    let releaseImage = () => {};
    const pendingImage = new Promise<void>((resolve) => {
      releaseImage = resolve;
    });
    const svg =
      '<svg xmlns="http://www.w3.org/2000/svg" width="640" height="360"><rect width="640" height="360" fill="red"/></svg>';
    await page.route("**/media/e2e/reader-media/*.svg", (route) =>
      route.fulfill({ contentType: "image/svg+xml", body: svg }),
    );
    let bodyRequests = 0;
    await page.route("**/e2e/reader-body.html", (route) =>
      route.fulfill({
        contentType: "text/html",
        body:
          bodyRequests++ === 0
            ? '<figure><img src="/media/e2e/handoff.svg" width="640" height="480" loading="lazy"></figure><p>First article body</p>'
            : "<p>Next article body</p>",
      }),
    );
    await page.route("**/media/e2e/handoff.svg", async (route) => {
      await pendingImage;
      if (outcome === "failed") await route.abort();
      else
        await route.fulfill({
          contentType: "image/svg+xml",
          body: svg.replaceAll("360", "480"),
        });
    });
    try {
      await page.emulateMedia({ reducedMotion: "reduce" });
      await page.setViewportSize({ width, height: 900 });
      await page.addInitScript(() => {
        const state = window as typeof window & {
          decodedImages: HTMLImageElement[];
          temporaryLeads: number;
        };
        state.decodedImages = [];
        state.temporaryLeads = 0;
        const decode = HTMLImageElement.prototype.decode;
        HTMLImageElement.prototype.decode = async function () {
          await decode.call(this);
          state.decodedImages.push(this);
        };
        new MutationObserver((records) => {
          for (const record of records)
            for (const node of record.addedNodes) {
              if (
                node instanceof Element &&
                (node.matches(".article-lead") ||
                  node.querySelector(".article-lead"))
              )
                state.temporaryLeads++;
            }
        }).observe(document, { childList: true, subtree: true });
      });
      const requested = page.waitForRequest("**/media/e2e/handoff.svg");
      await page.goto("/e2e/header-fixture.html?view=reader&media=article");
      await requested;
      const lead = page.locator(".article-lead");
      await expect(lead).toHaveCount(0);
      await expect(page.locator(".extraction-loading")).toBeVisible();
      await expect(page.locator(".article-body")).toHaveCount(0);
      if (outcome === "navigated") {
        await page.keyboard.press("n");
        await expect(page.locator(".article-body")).toHaveText(
          "Next article body",
        );
      }
      const finished =
        outcome === "navigated"
          ? page.waitForResponse("**/media/e2e/handoff.svg")
          : undefined;
      releaseImage();
      if (outcome === "navigated") {
        await finished;
        await page.evaluate(() => new Promise(requestAnimationFrame));
        await expect(page.locator(".article-body")).toHaveText(
          "Next article body",
        );
        await expect(lead).toHaveAttribute(
          "src",
          "/media/e2e/reader-media/1.svg",
        );
      } else {
        await expect(page.locator(".article-body")).toContainText(
          "First article body",
        );
        await expect(lead).toHaveCount(0);
        if (outcome === "loaded") {
          const fitted = Math.min(640, width - 44);
          await expect
            .poll(async () => {
              const bounds = await page
                .locator(".article-body img")
                .boundingBox();
              return bounds
                ? {
                    width: Math.round(bounds.width),
                    // How far the height is off the image's 4:3.
                    aspect: Math.round(bounds.height - (bounds.width * 3) / 4),
                  }
                : "missing";
            })
            .toEqual({ width: fitted, aspect: 0 });
          await expect
            .poll(() =>
              page.locator(".article-body img").evaluate((image) =>
                (
                  window as typeof window & {
                    decodedImages: HTMLImageElement[];
                  }
                ).decodedImages.includes(image as HTMLImageElement),
              ),
            )
            .toBe(true);
          await expect
            .poll(() =>
              page.evaluate(
                () =>
                  (window as typeof window & { temporaryLeads: number })
                    .temporaryLeads,
              ),
            )
            .toBe(0);
          await page.screenshot({
            path: testInfo.outputPath("reader-handoff.png"),
          });
          await expect
            .poll(() =>
              page
                .locator(".article-body img")
                .evaluate(
                  (element: HTMLImageElement) =>
                    element.complete && element.naturalWidth > 0,
                ),
            )
            .toBe(true);
          // Fire load once, outside the poll, so a retry can't re-fire it
          // and pass on a second wrapper (#58).
          const body = page.locator(".article-body img");
          await body.evaluate((image) => {
            (
              image as HTMLImageElement & { wrapperBefore?: Node | null }
            ).wrapperBefore = image.parentElement;
            image.dispatchEvent(new Event("load"));
          });
          await expect
            .poll(() =>
              body.evaluate(
                (image) =>
                  image.parentElement ===
                  (image as HTMLImageElement & { wrapperBefore?: Node | null })
                    .wrapperBefore,
              ),
            )
            .toBe(true);
        }
      }
    } finally {
      releaseImage();
    }
  });
}

for (const body of ["", "<p>Text-only article</p>", null]) {
  test(`reader shows the stored lead after resolving a body without a leading image: ${body}`, async ({
    page,
  }) => {
    let releaseBody = () => {};
    const pendingBody = new Promise<void>((resolve) => {
      releaseBody = resolve;
    });
    await page.route("**/e2e/reader-body.html", async (route) => {
      await pendingBody;
      await route.fulfill({
        status: body === null ? 500 : 200,
        contentType: "text/html",
        body: body ?? "",
      });
    });
    await page.route("**/media/e2e/reader-media/*.svg", (route) =>
      route.fulfill({
        contentType: "image/svg+xml",
        body: '<svg xmlns="http://www.w3.org/2000/svg" width="640" height="360"/>',
      }),
    );
    try {
      await page.goto("/e2e/header-fixture.html?view=reader&media=article");
      await expect(page.locator(".extraction-loading")).toBeVisible();
      await expect(page.locator(".article-lead")).toHaveCount(0);
      releaseBody();
      await expect(page.locator(".article-lead")).toBeVisible();
      await expect(page.locator(".extraction-loading")).toHaveCount(0);
      if (body)
        await expect(page.locator(".article-body")).toHaveText(
          "Text-only article",
        );
      else await expect(page.locator(".article-body")).toHaveCount(0);
    } finally {
      releaseBody();
    }
  });
}

const leadCopy =
  '<figure><img src="/media/e2e/lead-copy.svg" width="640" height="360" data-lead-image=""><figcaption>Copy caption</figcaption></figure>';
for (const { position, body } of [
  {
    position: "partway",
    body: `<p>Opening paragraph</p>${leadCopy}<p>Closing paragraph</p>`,
  },
  {
    position: "first",
    body: `${leadCopy}<p>Opening paragraph</p><p>Closing paragraph</p>`,
  },
]) {
  for (const width of [1280, 390]) {
    test(`reader shows a Lead Image the body repeats ${position} once, at the top, at ${width}px`, async ({
      page,
    }) => {
      await page.setViewportSize({ width, height: 800 });
      const svg =
        '<svg xmlns="http://www.w3.org/2000/svg" width="640" height="360"/>';
      await page.route("**/media/e2e/reader-media/*.svg", (route) =>
        route.fulfill({ contentType: "image/svg+xml", body: svg }),
      );
      await page.route("**/media/e2e/lead-copy.svg", (route) =>
        route.fulfill({ contentType: "image/svg+xml", body: svg }),
      );
      await page.route("**/e2e/reader-body.html", (route) =>
        route.fulfill({ contentType: "text/html", body }),
      );
      await page.goto("/e2e/header-fixture.html?view=reader&media=article");
      const articleBody = page.locator(".article-body");
      await expect(articleBody).toContainText("Closing paragraph");
      await expect(page.locator(".article-lead")).toBeVisible();
      await expect(articleBody.locator("img")).toHaveCount(0);
      await expect(articleBody).not.toContainText("Copy caption");
      // The removed figure leaves no gap above the body's first paragraph.
      await expect
        .poll(() =>
          articleBody.evaluate((element) => {
            const first = element.querySelector("p");
            if (!first) return Number.NaN;
            return Math.round(
              first.getBoundingClientRect().top -
                element.getBoundingClientRect().top,
            );
          }),
        )
        .toBe(0);
    });
  }
}

for (const width of [1280, 390]) {
  test(`reader keeps the Lead Image at the top when another image follows the body's copy of it, at ${width}px`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 800 });
    const svg =
      '<svg xmlns="http://www.w3.org/2000/svg" width="640" height="360"/>';
    await page.route(
      /\/media\/e2e\/(reader-media\/.*|lead-copy|other-image)\.svg$/,
      (route) => route.fulfill({ contentType: "image/svg+xml", body: svg }),
    );
    await page.route("**/e2e/reader-body.html", (route) =>
      route.fulfill({
        contentType: "text/html",
        body: `${leadCopy}<figure><img src="/media/e2e/other-image.svg" width="640" height="360"><figcaption>Other caption</figcaption></figure><p>Closing paragraph</p>`,
      }),
    );
    await page.goto("/e2e/header-fixture.html?view=reader&media=article");
    const articleBody = page.locator(".article-body");
    await expect(articleBody).toContainText("Closing paragraph");
    await expect(page.locator(".article-lead")).toBeVisible();
    await expect(articleBody.locator("img")).toHaveCount(1);
    await expect(articleBody.locator("img")).toHaveAttribute(
      "src",
      "/media/e2e/other-image.svg",
    );
    await expect(articleBody).toContainText("Other caption");
    await expect(articleBody).not.toContainText("Copy caption");
    await expect
      .poll(async () => {
        const lead = await page.locator(".article-lead").boundingBox();
        const other = await articleBody.locator("img").boundingBox();
        return lead && other ? other.y >= lead.y + lead.height : false;
      })
      .toBe(true);
  });
}

for (const { media, width } of [
  { media: "article", width: 1280 },
  { media: "article", width: 390 },
  { media: "video", width: 1280 },
  { media: "video", width: 390 },
]) {
  test(`reader replaces ${media} media at ${width}px while the next image loads`, async ({
    page,
  }, testInfo) => {
    let releaseImage = () => {};
    const pendingImage = new Promise<void>((resolve) => {
      releaseImage = resolve;
    });
    await page.route("**/media/e2e/reader-media/*.svg", async (route) => {
      const next = new URL(route.request().url()).pathname.includes("/1");
      if (next) await pendingImage;
      await route.fulfill({
        contentType: "image/svg+xml",
        body: `<svg xmlns="http://www.w3.org/2000/svg" width="640" height="360"><rect width="640" height="360" fill="${next ? "blue" : "red"}"/></svg>`,
      });
    });

    try {
      await page.setViewportSize({ width, height: 900 });
      await page.goto(`/e2e/header-fixture.html?view=reader&media=${media}`);
      const reader = page.locator(".reader");
      const image = reader.locator(
        media === "article" ? ".article-lead" : ".video-media-band img",
      );
      await image.evaluate((element: HTMLImageElement) => element.decode());
      const previousImage = await image.elementHandle();
      if (!previousImage) throw new Error("Reader image is missing");

      // Updating an item in place must preserve its already loaded media.
      await page.keyboard.press(".");
      await expect(
        reader.locator(".chrome-group--judge button").first(),
      ).toHaveAttribute("aria-pressed", "true");
      await expect
        .poll(() =>
          image.evaluate(
            (element, previous) => element === previous,
            previousImage,
          ),
        )
        .toBe(true);

      await page.keyboard.press("n");
      await expect(reader.locator("h1")).toHaveText("Reader media item 1");
      await expect(reader.locator(".article-summary")).toContainText(
        "Summary for reader media item 1.",
      );
      await expect
        .poll(() => previousImage.evaluate((element) => element.isConnected))
        .toBe(false);
      expect(await previousImage.getAttribute("src")).toBeNull();
      expect(await previousImage.getAttribute("srcset")).toBeNull();
      await expect(image).toHaveAttribute(
        "src",
        "/media/e2e/reader-media/1.svg",
      );
      await expect
        .poll(() =>
          image.evaluate((element: HTMLImageElement) => element.naturalWidth),
        )
        .toBe(0);
      // The pending image still holds its room.
      await expect
        .poll(async () => {
          const bounds = await image.boundingBox();
          return bounds ? Math.min(bounds.width, bounds.height) : 0;
        })
        .toBeGreaterThan(0);
      await page.screenshot({
        path: testInfo.outputPath("next-image-pending.png"),
        animations: "disabled",
      });

      releaseImage();
      await expect
        .poll(() =>
          image.evaluate(
            (element: HTMLImageElement) =>
              element.complete && element.naturalWidth > 0,
          ),
        )
        .toBe(true);
      await expect
        .poll(() =>
          image.evaluate((element: HTMLImageElement) => element.currentSrc),
        )
        .toContain("/media/e2e/reader-media/1-");
    } finally {
      releaseImage();
    }
  });
}
