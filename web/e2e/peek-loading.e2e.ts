import { deflateSync } from "node:zlib";
import { screenshotPixels } from "./contrast";
import { openGrid } from "./grid-fixture";
import { proofPaper } from "./palette";
import { expect, type Page, test } from "./test";
import { line, touchGesture } from "./touch";

// What the grid's image Peek shows and fetches while its images load, through
// the App with routed images (#216).

// Two flat colours, so a pixel says which image the frame shows.
const first = "/media/e2e-peek/first.svg";
const second = "/media/e2e-peek/second.svg";
const flat = (fill: string) =>
  `<svg xmlns="http://www.w3.org/2000/svg" width="1600" height="1000"><rect width="1600" height="1000" fill="${fill}"/></svg>`;

/** Answers requests for `path` after `ms`. The flag it returns stays true
 * until the first answer goes out, so a measurement that ends with it still
 * true was taken before the image arrived. */
async function hold(
  page: Page,
  path: string,
  ms: number,
  answer: { contentType: string; body: string | Buffer },
) {
  let held = true;
  await page.route(`**${path}`, async (route) => {
    await new Promise((resolve) => setTimeout(resolve, ms));
    held = false;
    await route.fulfill(answer).catch(() => {});
  });
  return () => held;
}

/** Serves the two images, holding the second for `ms`, and opens the Peek on
 * the first. */
async function openSlowPeek(page: Page, ms: number) {
  await page.route(`**${first}`, (route) =>
    route.fulfill({ contentType: "image/svg+xml", body: flat("#d02020") }),
  );
  const held = await hold(page, second, ms, {
    contentType: "image/svg+xml",
    body: flat("#20a040"),
  });
  await openGrid(page, "image", false, "M", {
    lead: { media_url: first },
    body: `<p>Article body</p><img src="${second}" width="1600" height="1000" alt="Second"><img src="/media/e2e/lightbox-images/3.svg" width="1600" height="1000" alt="Third">`,
  });
  await page.keyboard.press("i");
  await expect(page.locator(".lb-counter")).toHaveText("1 / 3");
  await expect.poll(() => shown(page)).toBe("first");
  return held;
}

/** Which image is drawn at the centre of where the frame rests, a settling
 * swipe's neighbour included. */
async function shown(page: Page) {
  const box = await page.locator(".lb-frame").evaluate((frame) => {
    const element = frame as HTMLElement;
    return {
      x: element.offsetLeft,
      y: element.offsetTop,
      width: element.offsetWidth,
      height: element.offsetHeight,
    };
  });
  const png = await page.screenshot({
    clip: {
      x: Math.round(box.x + box.width / 2),
      y: Math.round(box.y + box.height / 2),
      width: 1,
      height: 1,
    },
  });
  const [[r, g]] = await screenshotPixels(page, png);
  return r > 150 && g < 80 ? "first" : g > 120 && r < 80 ? "second" : "other";
}

/** Polls, through the second image's load, that the frame never draws the
 * first image and shows the Peek's loading state, then the second image. */
async function expectNoPreviousImage(page: Page, held: () => boolean) {
  const progress = page.locator(".lb-frame .lb-progress");
  let polls = 0;
  while (held()) {
    const drawn = await shown(page);
    const loading = await progress.isVisible();
    if (!held()) break;
    expect(drawn).not.toBe("first");
    expect(loading).toBe(true);
    polls++;
  }
  expect(polls).toBeGreaterThan(3);
  await expect.poll(() => shown(page)).toBe("second");
  await expect(page.locator(".lb-frame .lb-progress")).toHaveCount(0);
}

// Moving to an image that hasn't loaded shows the loading state under the new
// counter, never the previous image (PD2-4).
test.describe("an image still loading", () => {
  test("at 1280 by key: no previous image shows during the load", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 844 });
    const held = await openSlowPeek(page, 2000);
    await page.keyboard.press("ArrowRight");
    await expect(page.locator(".lb-counter")).toHaveText("2 / 3");
    await expectNoPreviousImage(page, held);
  });

  test.describe("under touch at 390", () => {
    test.use({ viewport: { width: 390, height: 844 }, hasTouch: true });

    test("by swipe: no previous image shows during the load", async ({
      page,
    }) => {
      const held = await openSlowPeek(page, 2000);
      await touchGesture(page, [line({ x: 345, y: 422 }, { x: 45, y: 422 })]);
      await expect(page.locator(".lb-counter")).toHaveText("2 / 3");
      // The swipe settles first: the image it lands on is the frame's.
      await expect
        .poll(() =>
          page.locator(".lb-frame").evaluate((frame) => {
            const element = frame as HTMLElement;
            return Math.round(
              element.getBoundingClientRect().left - element.offsetLeft,
            );
          }),
        )
        .toBe(0);
      await expectNoPreviousImage(page, held);
    });
  });
});

// A big set loads what's in view first: the current image and one neighbour
// on each side, and the filmstrip tiles in view; the Lead's tile is its
// smallest variant (PD2-8).
for (const viewport of [
  { width: 1280, height: 844 },
  { width: 390, height: 844 },
]) {
  test(`at ${viewport.width} a 61-image Peek fetches its frame images and the tiles in view`, async ({
    page,
  }) => {
    await page.setViewportSize(viewport);
    const requested = new Set<string>();
    let counting = false;
    await page.route("**/media/e2e-many/*.svg", async (route) => {
      const path = new URL(route.request().url()).pathname;
      if (counting) requested.add(path);
      await route.fulfill({
        contentType: "image/svg+xml",
        body: flat("#406080"),
      });
    });
    const variant = (width: number) => ({
      url: `/media/e2e-many/lead-${width}.svg`,
      width,
      height: (width * 5) / 8,
    });
    const { cell } = await openGrid(page, "image", false, "M", {
      lead: {
        media_url: "/media/e2e-many/lead-1600.svg",
        media_variants: [variant(160), variant(640), variant(1600)],
      },
      body: Array.from(
        { length: 60 },
        (_, i) =>
          `<img src="/media/e2e-many/${i + 1}.svg" width="1600" height="1000" alt="">`,
      ).join(""),
    });
    await expect
      .poll(() =>
        cell
          .locator("img")
          .first()
          .evaluate((image) => (image as HTMLImageElement).complete),
      )
      .toBe(true);
    // The cell's variant, which the frame shows soft until the sharp copy.
    const soft = new URL(
      await cell
        .locator("img")
        .first()
        .evaluate((image) => (image as HTMLImageElement).currentSrc),
    ).pathname;
    counting = true;
    await page.keyboard.press("i");
    await expect(page.locator(".lb-counter")).toHaveText("1 / 61");
    const tiles = page.locator(".lb-strip img");
    await expect(tiles.first()).toHaveJSProperty("complete", true);
    expect(
      new URL(
        await tiles
          .first()
          .evaluate((image) => (image as HTMLImageElement).currentSrc),
      ).pathname,
    ).toBe("/media/e2e-many/lead-160.svg");
    // The sources of the tiles in view, inside the strip's visible box, once
    // each has loaded.
    const tilesInView = () =>
      page.locator(".lb-strip").evaluate((strip) => {
        const box = strip.getBoundingClientRect();
        const shown = Array.from(strip.querySelectorAll("img")).filter(
          (image) => {
            const tile = image.getBoundingClientRect();
            return (
              tile.right > Math.max(0, box.left) &&
              tile.left < Math.min(innerWidth, box.right)
            );
          },
        );
        return shown.every((image) => image.src && image.complete)
          ? shown.map((image) => new URL(image.src).pathname)
          : [];
      });
    await expect
      .poll(async () => (await tilesInView()).length)
      .toBeGreaterThan(4);
    const first = await tilesInView();
    expect(first.length).toBeLessThan(40);
    // A request that should never come has no event to wait for, so End
    // follows: its image and tiles arrive after any the open sent, in order.
    await page.keyboard.press("End");
    await expect(page.locator(".lb-counter")).toHaveText("61 / 61");
    await expect(page.locator(".lb-frame .lb-image")).toHaveAttribute(
      "data-decoded",
      "",
    );
    await expect
      .poll(async () =>
        (await tilesInView()).includes("/media/e2e-many/60.svg"),
      )
      .toBe(true);
    const last = await tilesInView();
    // The Lead's soft and sharp copies and its neighbour on opening; the
    // last image and its neighbour at the end; and the tiles in view at
    // either end.
    const expected = new Set([
      soft,
      "/media/e2e-many/lead-1600.svg",
      "/media/e2e-many/1.svg",
      "/media/e2e-many/59.svg",
      "/media/e2e-many/60.svg",
      ...first,
      ...last,
    ]);
    expect([...requested].filter((path) => !expected.has(path))).toEqual([]);
  });
}

// A tile far from the open image moves to a body image still waiting, lazy,
// which loads once the Peek reaches it rather than failing (#216).
test("at 1280 a filmstrip tile far from the open image shows that image", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 844 });
  await page.route("**/media/e2e-many/*.svg", (route) =>
    route.fulfill({ contentType: "image/svg+xml", body: flat("#406080") }),
  );
  await openGrid(page, "body", false, "M", {
    body: Array.from(
      { length: 20 },
      (_, i) =>
        `<img src="/media/e2e-many/${i + 1}.svg" width="1600" height="1000" alt="">`,
    ).join(""),
  });
  await page.keyboard.press("i");
  await expect(page.locator(".lb-counter")).toHaveText("1 / 20");
  await page.getByRole("button", { name: "Image 9", exact: true }).click();
  await expect(page.locator(".lb-counter")).toHaveText("9 / 20");
  await expect(page.locator(".lb-failure")).toHaveCount(0);
  await expect(page.locator(".lb-frame .lb-image")).toHaveAttribute(
    "data-decoded",
    "",
  );
});

/** A 400×250 PNG, transparent but for one dark line across its middle. */
function transparentPng() {
  const [width, height] = [400, 250];
  const crcTable = Array.from({ length: 256 }, (_, n) => {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    return c >>> 0;
  });
  const crc = (bytes: Buffer) => {
    let c = 0xffffffff;
    for (const byte of bytes) c = crcTable[(c ^ byte) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  };
  const chunk = (type: string, data: Buffer) => {
    const body = Buffer.concat([Buffer.from(type, "ascii"), data]);
    const length = Buffer.alloc(4);
    length.writeUInt32BE(data.length);
    const sum = Buffer.alloc(4);
    sum.writeUInt32BE(crc(body));
    return Buffer.concat([length, body, sum]);
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header.set([8, 6, 0, 0, 0], 8); // 8-bit RGBA
  const rows = Buffer.alloc((width * 4 + 1) * height);
  for (let y = 120; y < 130; y++)
    for (let x = 0; x < width; x++)
      rows.set([20, 22, 26, 255], y * (width * 4 + 1) + 1 + x * 4);
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", header),
    chunk("IDAT", deflateSync(rows)),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

// A transparent image's dark lines stay readable: every image gets a Proof
// Paper backing once it decodes, and none before (PD2-9).
test("at 1280 a transparent PNG's backing is Proof Paper once decoded, and none before", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 844 });
  const clear = "/media/e2e-peek/clear.png";
  const held = await hold(page, clear, 1500, {
    contentType: "image/png",
    body: transparentPng(),
  });
  await openGrid(page, "body", false, "M", {
    body: `<p>Article body</p><img src="${clear}" width="400" height="250" alt="A line">`,
  });
  await page.keyboard.press("i");
  const image = page.locator(".lb-frame .lb-image");
  const backing = () =>
    image.evaluate((element) => getComputedStyle(element).backgroundColor);
  await expect(image).toBeAttached();
  let polls = 0;
  while (held()) {
    const colour = await backing();
    if (!held()) break;
    expect(colour).toBe("rgba(0, 0, 0, 0)");
    polls++;
  }
  expect(polls).toBeGreaterThan(3);
  await expect.poll(backing).toBe(proofPaper);
  // The backing is the image's own rectangle, the frame's.
  await expect
    .poll(() =>
      image.evaluate((element) => {
        const own = element.getBoundingClientRect();
        const frame = element.parentElement?.getBoundingClientRect();
        return [
          own.width,
          own.height,
          frame?.width ?? 0,
          frame?.height ?? 0,
        ].map(Math.round);
      }),
    )
    .toEqual([400, 250, 400, 250]);
});

// The sharper copy stands in for a soft image that fails: once it loads, the
// frame leaves its loading state and the image sits on Proof Paper (#216).
test("at 1280 a Lead whose soft variant fails shows its sharp copy, with no loading state", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 844 });
  await page.route("**/media/e2e-soft/*.svg", (route) =>
    new URL(route.request().url()).pathname.endsWith("lead-1600.svg")
      ? route.fulfill({ contentType: "image/svg+xml", body: flat("#20a040") })
      : route.fulfill({ status: 404, body: "" }),
  );
  const variant = (width: number) => ({
    url: `/media/e2e-soft/lead-${width}.svg`,
    width,
    height: (width * 5) / 8,
  });
  await openGrid(page, "image", false, "M", {
    lead: {
      media_url: "/media/e2e-soft/lead-1600.svg",
      media_variants: [variant(320), variant(640), variant(1600)],
    },
  });
  await page.keyboard.press("i");
  const sharp = page.locator(".lb-frame .lb-sharp");
  await expect(sharp).toHaveJSProperty("complete", true);
  await expect.poll(() => shown(page)).toBe("second");
  await expect(page.locator(".lb-frame .lb-progress")).toHaveCount(0);
  await expect(page.locator(".lb-failure")).toHaveCount(0);
  await expect
    .poll(() =>
      sharp.evaluate((element) => getComputedStyle(element).backgroundColor),
    )
    .toBe(proofPaper);
});

// A decode that rejects on an image that has loaded still ends the loading
// state, and fails nothing: the browser draws what it loaded (#216).
test("at 1280 an image whose decode rejects after it loads leaves the loading state", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 844 });
  const path = "/media/e2e-peek/undecodable.svg";
  await page.route(`**${path}`, (route) =>
    route.fulfill({ contentType: "image/svg+xml", body: flat("#20a040") }),
  );
  // Every read of it, the frame's own image's and the Peek's of the body's.
  await page.addInitScript((path) => {
    const decode = HTMLImageElement.prototype.decode;
    HTMLImageElement.prototype.decode = function () {
      if (this.src.endsWith(path))
        return Promise.reject(new DOMException("", "EncodingError"));
      return decode.call(this);
    };
  }, path);
  await openGrid(page, "body", false, "M", {
    body: `<p>Article body</p><img src="${path}" width="1600" height="1000" alt="Undecodable">`,
  });
  await page.keyboard.press("i");
  await expect(page.locator(".lb-frame .lb-image")).toHaveJSProperty(
    "complete",
    true,
  );
  await expect.poll(() => shown(page)).toBe("second");
  await expect(page.locator(".lb-frame .lb-progress")).toHaveCount(0);
  await expect(page.locator(".lb-failure")).toHaveCount(0);
  await expect(page.locator(".lb-frame .lb-image")).toBeVisible();
});

// A body image whose request has already failed when the Peek reaches it is
// complete with no size: the Peek shows the failure card, as for one that
// fails while shown, rather than sizing itself by a 0×0 image (#212). An SVG
// with no size may have only a viewBox, so a broken one fails through the
// shown image's own error.
for (const missing of [
  "/media/e2e-peek/missing.jpg",
  "/media/e2e-peek/missing.svg",
])
  test(`at 1280 a body image that 404ed before the Peek reaches it shows the failure card, at ${missing.slice(-3)}`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 844 });
    await page.route(`**${first}`, (route) =>
      route.fulfill({ contentType: "image/svg+xml", body: flat("#d02020") }),
    );
    await page.route(`**${missing}`, (route) =>
      route.fulfill({ status: 404, body: "" }),
    );
    await openGrid(page, "image", false, "M", {
      lead: { media_url: first },
      body: `<p>Article body</p><img src="${missing}" alt="Missing">`,
    });
    await page.keyboard.press("i");
    await expect(page.locator(".lb-counter")).toHaveText("1 / 2");
    // The body's images start loading as it is parsed, the second one too.
    await expect
      .poll(() =>
        page.evaluate(
          (missing) =>
            performance
              .getEntriesByType("resource")
              .some((entry) => entry.name.endsWith(missing)),
          missing,
        ),
      )
      .toBe(true);
    await page.keyboard.press("j");
    await expect(page.locator(".lb-counter")).toHaveText("2 / 2");
    const failure = page.locator(".lb-frame .lb-failure");
    await expect(failure).toContainText("Image could not be loaded.");
    await expect(failure).toHaveRole("status");
    await expect(failure).toBeVisible();
  });

// A diagram SVG with only a viewBox has no intrinsic size, so it can load
// with a natural width of 0: once loaded, the Peek shows it, never the
// failure card a broken image gets (#212). Chromium gives such an SVG a
// default 240×150, so the step reports 0, as engines that follow the
// spec's "no natural dimensions" do. WebKit has rejected such an SVG's
// decode too, so the Peek never relies on decode for an SVG.
// An SVG served from a URL with no .svg, as an image proxy's, is told by its
// decode alone.
for (const { decode, diagram } of [
  { decode: "decodes", diagram: "/media/e2e-peek/diagram.svg" },
  { decode: "rejects its decode", diagram: "/media/e2e-peek/diagram.svg" },
  {
    decode: "decodes at a URL with no .svg",
    diagram: "/media/e2e-peek/diagram",
  },
] as const)
  test(`at 1280 a body SVG with only a viewBox, already loaded, that ${decode} shows in the Peek with no failure card`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 844 });
    await page.route(`**${first}`, (route) =>
      route.fulfill({ contentType: "image/svg+xml", body: flat("#d02020") }),
    );
    await page.route(`**${diagram}`, (route) =>
      route.fulfill({
        contentType: "image/svg+xml",
        body: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 160 100"><rect width="160" height="100" fill="#20a040"/></svg>`,
      }),
    );
    await page.addInitScript(
      ({ diagram, rejects }) => {
        for (const name of ["naturalWidth", "naturalHeight"] as const) {
          const own = Object.getOwnPropertyDescriptor(
            HTMLImageElement.prototype,
            name,
          );
          Object.defineProperty(HTMLImageElement.prototype, name, {
            configurable: true,
            get(this: HTMLImageElement) {
              return this.currentSrc.endsWith(diagram)
                ? 0
                : own?.get?.call(this);
            },
          });
        }
        if (!rejects) return;
        const decode = HTMLImageElement.prototype.decode;
        HTMLImageElement.prototype.decode = function () {
          if (this.src.endsWith(diagram))
            return Promise.reject(new DOMException("", "EncodingError"));
          return decode.call(this);
        };
      },
      { diagram, rejects: decode === "rejects its decode" },
    );
    await openGrid(page, "image", false, "M", {
      lead: { media_url: first },
      body: `<p>Article body</p><img src="${diagram}" alt="Diagram">`,
    });
    await page.keyboard.press("i");
    await expect(page.locator(".lb-counter")).toHaveText("1 / 2");
    // The body's images start loading as it is parsed, the diagram too.
    await expect
      .poll(() =>
        page.evaluate(
          (diagram) =>
            performance
              .getEntriesByType("resource")
              .some(
                (entry) =>
                  entry.name.endsWith(diagram) &&
                  (entry as PerformanceResourceTiming).responseEnd > 0,
              ),
          diagram,
        ),
      )
      .toBe(true);
    await page.keyboard.press("j");
    await expect(page.locator(".lb-counter")).toHaveText("2 / 2");
    await expect(page.locator(".lb-frame .lb-image")).toBeVisible();
    await expect(page.locator(".lb-frame .lb-failure")).toHaveCount(0);
  });

// A caption that is one long URL wraps inside the caption, rather than being
// cut off with no way to open it (PD2-20).
for (const width of [390, 1280]) {
  test(`at ${width} a caption that is one 300-character URL wraps inside the caption's width`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 844 });
    const url = `https://example.com/${"a".repeat(280)}`.slice(0, 300);
    expect(url).toHaveLength(300);
    await openGrid(page, "body", false, "M", {
      body: `<figure><img src="/media/e2e/lightbox-images/2.svg" width="1600" height="1000" alt=""><figcaption>${url}</figcaption></figure>`,
    });
    await page.keyboard.press("i");
    const caption = page.locator("#lb-caption");
    await expect(caption).toHaveText(url);
    await expect
      .poll(() =>
        caption.evaluate((element) => {
          // Every line of the text, inside the caption's box and the view.
          const box = element.getBoundingClientRect();
          const text = document.createRange();
          text.selectNodeContents(element);
          const lines = Array.from(text.getClientRects());
          return (
            lines.length > 1 &&
            box.left >= 0 &&
            box.right <= innerWidth &&
            lines.every(
              (line) =>
                line.left >= box.left - 1 && line.right <= box.right + 1,
            )
          );
        }),
      )
      .toBe(true);
    // Wrapped, it is clamped like any long caption, and opens in full.
    await expect(caption).toHaveAttribute("role", "button");
  });
}
