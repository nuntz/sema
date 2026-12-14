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

export async function loadGridLightboxImages(
  item: Item,
  lead: LightboxImage | undefined,
  signal: AbortSignal,
): Promise<PeekImages> {
  const fallback = lead ? [lead] : [];
  const loaded = (images: LightboxImage[]) => ({ images, failed: false });
  // A body that fails keeps the lead, if any, as the whole set.
  const failed = () => ({ images: fallback, failed: !signal.aborted });
  if (!hasPeekBody(item) || signal.aborted) return loaded(fallback);
  try {
    const response = await fetch(item.body_url, {
      credentials: "same-origin",
      signal,
    });
    if (!response.ok) return failed();
    const markup = await response.text();
    if (signal.aborted) return loaded(fallback);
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
    if (!lead) return loaded(images);
    // Grid thumbnails can render below the reader's 200px cutoff. Keep the
    // already-open lead and its origin even when that geometry filters it out.
    const leadURL = new URL(lead.src, document.baseURI).href;
    return loaded([lead, ...images.filter((image) => image.src !== leadURL)]);
  } catch {
    return failed();
  }
}
