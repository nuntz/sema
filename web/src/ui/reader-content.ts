import { decodeImageWithin } from "../image-decode";

const LEADING_IMAGE = /^\s*(?:(?:<p|<a|<figure)(?:\s[^>]*)?>\s*)*<img(?:\s|>)/i;

export function hasLeadingImage(markup: string): boolean {
  return LEADING_IMAGE.test(markup);
}

export interface PreparedReaderBody {
  element: HTMLDivElement;
  leadingImage: boolean;
  /** Words of the text the reader shows, for the reading time. */
  words: number;
}

export async function prepareReaderBody(
  markup: string,
): Promise<PreparedReaderBody> {
  const element = document.createElement("div");
  element.className = "article-body";
  // Template content is inert: reject remote thumbnails before any image can load.
  const template = document.createElement("template");
  template.innerHTML = markup;
  for (const source of template.content.querySelectorAll(".media-card source"))
    source.remove();
  for (const image of template.content.querySelectorAll<HTMLImageElement>(
    ".media-card img",
  )) {
    if (!firstPartyThumbnail(image)) image.remove();
  }
  // A body led by its own image shows it in place of the Lead Image. A body
  // led by the marked copy of the Lead Image is not image-led: the Lead Image
  // shows at the top, even when another image follows the copy.
  const leadingImage =
    hasLeadingImage(template.innerHTML) &&
    !template.content.querySelector("img")?.hasAttribute("data-lead-image");
  // Ingest marks the body's copy of the Lead Image; the Lead Image already
  // shows at the top, so the copy goes, caption and all.
  for (const copy of template.content.querySelectorAll("img[data-lead-image]"))
    (copy.closest("figure") ?? copy).remove();
  // An image can fail before the body is on the page, where the reader's own
  // listener can't hear it.
  for (const image of template.content.querySelectorAll("img"))
    image.addEventListener("error", () => markImageFailed(image), {
      once: true,
    });
  element.append(template.content);
  const image = leadingImage ? element.querySelector("img") : null;
  if (image) {
    // Decode the node that will actually be displayed. Recreating it from HTML
    // after decoding a separate Image can still produce a blank WebKit frame.
    image.loading = "eager";
    image.decoding = "sync";
    // Broken or stalled media must not block the article indefinitely.
    await decodeImageWithin(image, 4_000);
  }
  const words = (element.textContent ?? "").split(/\s+/).filter(Boolean).length;
  return { element, leadingImage, words };
}

/** Marks an image that failed to load: it collapses, figure and all, instead
 * of leaving a blank box, and leaves the Peek's set (#207, R2-18). */
export function markImageFailed(image: HTMLImageElement): void {
  image.dataset.loadFailed = "";
}

export function firstPartyThumbnail(image: HTMLImageElement): boolean {
  const src = image.getAttribute("src");
  if (!src) return false;
  try {
    if (new URL(src, location.href).origin !== location.origin) return false;
  } catch {
    return false;
  }
  image.removeAttribute("srcset");
  image.referrerPolicy = "no-referrer";
  image.loading = "lazy";
  return true;
}
