import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { Item } from "../types";
import {
  createEarlyPeekBody,
  gridLightboxLead,
  loadGridLightboxImages,
} from "./grid-lightbox";

const item = {
  title: "Harbour at dawn",
  media_url: "https://sema.test/media/lead.jpg",
  media_w: 800,
  media_h: 600,
  media_variants: [{ url: "/media/large.jpg", width: 1600, height: 1200 }],
  has_body: true,
  body_url: "/archive/body.html",
} as Item;

function image(src: string) {
  return {
    src,
    alt: "",
    closest: () => null,
    getAttribute: () => null,
    getBoundingClientRect: () => ({ width: 0, height: 0 }),
  } as unknown as HTMLImageElement;
}

beforeEach(() => {
  // Minimal detached DOM for the node test environment; browser tests exercise parsing.
  vi.stubGlobal("document", {
    baseURI: "https://sema.test/",
    location: { origin: "https://sema.test" },
    createElement: () => ({
      innerHTML: "",
      querySelectorAll() {
        return Array.from(this.innerHTML.matchAll(/src="([^"]+)"/g), (match) =>
          image(match[1]),
        );
      },
    }),
  });
});
afterEach(() => vi.unstubAllGlobals());

it("builds the stored lead with dimensions and variants", () => {
  const element = image(item.media_url ?? "");
  expect(gridLightboxLead(item, element)).toEqual({
    element,
    src: item.media_url,
    width: 800,
    height: 600,
    variants: item.media_variants,
    alt: "Harbour at dawn",
    caption: "",
  });
  // The cell's own alt, when it has one, says more than the title.
  expect(
    gridLightboxLead(item, { ...element, alt: "Boats at anchor" })?.alt,
  ).toBe("Boats at anchor");
  for (const change of [
    { media_url: undefined },
    { media_type: "video" },
    { post_type: "video" },
  ])
    expect(
      gridLightboxLead({ ...item, ...change } as Item, element),
    ).toBeUndefined();
});

it("loads body images in order, filtering external images and duplicates", async () => {
  const fetcher = vi
    .fn()
    .mockImplementation(
      () =>
        new Response(
          '<img src="/media/lead.jpg"><img src="/media/a.jpg"><img src="https://other.test/b.jpg"><img src="/media/b.jpg">',
        ),
    );
  vi.stubGlobal("fetch", fetcher);
  const signal = new AbortController().signal;
  const lead = gridLightboxLead(item, image(item.media_url ?? ""));
  const { images, failed } = await loadGridLightboxImages(item, lead, signal);
  expect(failed).toBe(false);
  expect(images.map((member) => member.src)).toEqual([
    item.media_url,
    "https://sema.test/media/a.jpg",
    "https://sema.test/media/b.jpg",
  ]);
  // Body images wait, lazy, until the Peek reaches them (#216).
  expect(
    images
      .slice(1)
      .map((member) => [member.element.loading, member.element.decoding]),
  ).toEqual([
    ["lazy", "async"],
    ["lazy", "async"],
  ]);
  expect(fetcher).toHaveBeenCalledWith(item.body_url, {
    credentials: "same-origin",
    signal,
  });
  expect(
    (await loadGridLightboxImages(item, undefined, signal)).images,
  ).toHaveLength(3);
});

it("retains the lead after a failed fetch, and says the fetch failed", async () => {
  const lead = gridLightboxLead(item, image(item.media_url ?? ""));
  const signal = new AbortController().signal;
  for (const fetcher of [
    vi.fn().mockRejectedValue(new Error("offline")),
    vi.fn().mockResolvedValue(new Response("", { status: 500 })),
  ]) {
    vi.stubGlobal("fetch", fetcher);
    expect(await loadGridLightboxImages(item, lead, signal)).toEqual({
      images: [lead],
      failed: true,
    });
    // With no lead the set is empty, and still says the fetch failed rather
    // than that the body has no images.
    expect(await loadGridLightboxImages(item, undefined, signal)).toEqual({
      images: [],
      failed: true,
    });
  }
});

it("an empty body is no failure", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn().mockResolvedValue(new Response("<p>Only words</p>")),
  );
  expect(
    await loadGridLightboxImages(item, undefined, new AbortController().signal),
  ).toEqual({ images: [], failed: false });
});

it("an aborted fetch retains the lead and is no failure", async () => {
  const lead = gridLightboxLead(item, image(item.media_url ?? ""));
  const controller = new AbortController();
  vi.stubGlobal(
    "fetch",
    vi.fn().mockImplementation(() => {
      controller.abort();
      return Promise.resolve(new Response('<img src="/media/late.jpg">'));
    }),
  );
  expect(await loadGridLightboxImages(item, lead, controller.signal)).toEqual({
    images: [lead],
    failed: false,
  });
  expect(await loadGridLightboxImages(item, lead, controller.signal)).toEqual({
    images: [lead],
    failed: false,
  });
});

it("keeps the lead when its grid thumbnail is smaller than the reader cutoff", async () => {
  const element = image(item.media_url ?? "");
  Object.defineProperty(element, "naturalWidth", { value: 800 });
  element.getBoundingClientRect = () =>
    ({ width: 150, height: 100 }) as DOMRect;
  const lead = gridLightboxLead(item, element);
  vi.stubGlobal(
    "fetch",
    vi
      .fn()
      .mockResolvedValue(
        new Response('<img src="/media/lead.jpg"><img src="/media/body.jpg">'),
      ),
  );
  const { images } = await loadGridLightboxImages(
    item,
    lead,
    new AbortController().signal,
  );
  expect(images).toHaveLength(2);
  expect(images[0]).toBe(lead);
  expect(images[1].src).toBe("https://sema.test/media/body.jpg");
});

it("an early body is fetched once, and the load uses it", async () => {
  const fetcher = vi
    .fn()
    .mockImplementation(() =>
      Promise.resolve(new Response('<img src="/media/a.jpg">')),
    );
  vi.stubGlobal("fetch", fetcher);
  const early = createEarlyPeekBody();
  early.prepare(item);
  early.prepare(item);
  const { images, failed } = await loadGridLightboxImages(
    item,
    undefined,
    new AbortController().signal,
    early.for(item),
  );
  expect(failed).toBe(false);
  expect(images.map(({ src }) => src)).toEqual([
    "https://sema.test/media/a.jpg",
  ]);
  expect(early.for(item)?.markup).toBe('<img src="/media/a.jpg">');
  expect(fetcher).toHaveBeenCalledTimes(1);
});

it("the next Item's early body replaces the last, aborting its fetch", () => {
  const signals: AbortSignal[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn().mockImplementation((_url, { signal }) => {
      signals.push(signal);
      return new Promise(() => {});
    }),
  );
  const next = { ...item, body_url: "/archive/next.html" } as Item;
  const early = createEarlyPeekBody();
  early.prepare(item);
  early.prepare(next);
  expect(signals.map(({ aborted }) => aborted)).toEqual([true, false]);
  expect(early.for(item)).toBeUndefined();
  expect(early.for(next)).toBeDefined();
  early.dispose();
  expect(signals[1].aborted).toBe(true);
});

it("an early body that fails is forgotten, and the load fetches again", async () => {
  const fetcher = vi
    .fn()
    .mockRejectedValueOnce(new Error("offline"))
    .mockResolvedValue(new Response('<img src="/media/a.jpg">'));
  vi.stubGlobal("fetch", fetcher);
  const early = createEarlyPeekBody();
  early.prepare(item);
  const failing = early.for(item);
  await failing?.loading;
  expect(early.for(item)).toBeUndefined();
  const { images } = await loadGridLightboxImages(
    item,
    undefined,
    new AbortController().signal,
    failing,
  );
  expect(images).toHaveLength(1);
  expect(fetcher).toHaveBeenCalledTimes(2);
});
