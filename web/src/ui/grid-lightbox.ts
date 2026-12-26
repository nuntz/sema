import type { Item } from "../types";
import { buildLightboxSet, type LightboxImage } from "./lightbox-set";

export function gridLightboxLead(
  item: Item,
  element: HTMLImageElement,
): LightboxImage | undefined {
  if (
    !item.media_url ||
    item.media_type === "video" ||
    item.post_type === "video"
  )
    return;
  return {
    element,
    src: item.media_url,
    // The image's own alt says more, when it has one.
    alt: element.alt || item.title,
    caption: "",
    width: item.media_w,
    height: item.media_h,
    variants: item.media_variants ?? [],
  };
}

/** Whether the Item has a body that may hold images for its Peek. */
export function hasPeekBody(item: Item): item is Item & { body_url: string } {
  return Boolean(item.has_body && item.body_url);
}

/** The images a Peek shows, and whether the body they came from failed to
 * load, so an empty set can say which it is (#131). */
export interface PeekImages {
  images: LightboxImage[];
  failed: boolean;
}

/** The markup of an Item's body, or undefined when it couldn't be loaded. */
async function fetchPeekBody(
  item: Item & { body_url: string },
  signal: AbortSignal,
): Promise<string | undefined> {
  try {
    const response = await fetch(item.body_url, {
      credentials: "same-origin",
      signal,
    });
    return response.ok ? await response.text() : undefined;
  } catch {
    return undefined;
  }
}

/** The set a Peek shows: the lead, if any, then the body's images. */
export function gridPeekImages(
  markup: string,
  lead: LightboxImage | undefined,
): LightboxImage[] {
  const container = document.createElement("div");
  container.className = "article-body";
  container.innerHTML = markup;
  const images = buildLightboxSet(container, lead);
  // Detached nodes never intersect the viewport, so a lazy one never loads:
  // the Peek makes the image it shows and its neighbours eager, and the rest
  // wait until it reaches them (#216).
  for (const image of images) {
    if (image.element === lead?.element) continue;
    image.element.loading = "lazy";
    image.element.decoding = "async";
  }
  if (!lead) return images;
  // Grid thumbnails can render below the reader's 200px cutoff. Keep the
  // already-open lead and its origin even when that geometry filters it out.
  const leadURL = new URL(lead.src, document.baseURI).href;
  return [lead, ...images.filter((image) => image.src !== leadURL)];
}

/** A body fetched before its Peek opens. */
export interface EarlyPeekBody {
  /** Set once it has loaded. */
  markup?: string;
  loading: Promise<string | undefined>;
}

/** Fetches an Item's body as a pointer reaches its Peek pill, so the Peek can
 * open on its whole set, at the size that set leaves its image, rather than
 * keep a filmstrip's room in case one arrives. It holds the last body asked
 * for, and forgets one that failed, so opening the Peek fetches it again. */
export function createEarlyPeekBody() {
  let held: (EarlyPeekBody & { url: string }) | undefined;
  let request: AbortController | undefined;
  return {
    prepare(item: Item) {
      if (!hasPeekBody(item) || held?.url === item.body_url) return;
      request?.abort();
      request = new AbortController();
      const body: EarlyPeekBody & { url: string } = {
        url: item.body_url,
        loading: fetchPeekBody(item, request.signal),
      };
      held = body;
      void body.loading.then((markup) => {
        body.markup = markup;
        if (markup === undefined && held === body) held = undefined;
      });
    },
    for: (item: Item): EarlyPeekBody | undefined =>
      held && held.url === item.body_url ? held : undefined,
    dispose: () => request?.abort(),
  };
}

export async function loadGridLightboxImages(
  item: Item,
  lead: LightboxImage | undefined,
  signal: AbortSignal,
  early?: EarlyPeekBody,
): Promise<PeekImages> {
  const fallback = lead ? [lead] : [];
  if (!hasPeekBody(item) || signal.aborted)
    return { images: fallback, failed: false };
  const markup = (await early?.loading) ?? (await fetchPeekBody(item, signal));
  if (signal.aborted) return { images: fallback, failed: false };
  // A body that fails keeps the lead, if any, as the whole set.
  if (markup === undefined) return { images: fallback, failed: true };
  return { images: gridPeekImages(markup, lead), failed: false };
}
