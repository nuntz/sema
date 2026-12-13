import type { MediaVariant } from "../types";

export interface LightboxImage {
  element: HTMLImageElement;
  src: string;
  alt: string;
  caption: string;
  width?: number;
  height?: number;
  variants?: MediaVariant[];
}

// An image that failed to load has nothing to show (reader-content.ts).
const excluded =
  "[data-load-failed], .media-card, .video-media-card, a.reddit-media-card, video, iframe, .video-wrapper, .iframe-wrapper, .video-container, .video-embed, .iframe-embed, .embed-container, .embed-responsive, .embed, [data-video]";

function imageOnlyLink(anchor: HTMLAnchorElement): boolean {
  const imageOnly = (node: Node): boolean => {
    if (node.nodeType === 3) return !node.textContent?.trim();
    if (node.nodeType !== 1) return true;
    const element = node as Element;
    // The reader's decorative pill includes its own text and SVG glyph.
    if (element.matches("span.lb-hover-pill")) return true;
    return (
      element.matches("img, picture, source, span.lb-inline") &&
      Array.from(element.childNodes).every(imageOnly)
    );
  };
  try {
    const href = new URL(anchor.getAttribute("href") ?? "", document.baseURI);
    return (
      /\.(jpe?g|png|gif|webp|avif|svg)$/i.test(href.pathname) &&
      Array.from(anchor.childNodes).every(imageOnly)
    );
  } catch {
    return false;
  }
}

/** Reads the injected DOM without mutating it. Unknown dimensions remain eligible. */
export function buildLightboxSet(
  body: ParentNode | null,
  lead?: LightboxImage,
): LightboxImage[] {
  const candidates: LightboxImage[] = [
    ...(lead ? [lead] : []),
    ...Array.from(body?.querySelectorAll<HTMLImageElement>("img") ?? []).map(
      (element) => ({
        element,
        src: element.src,
        alt: element.alt,
        // A body image without a figcaption is captioned by its alt; a lead
        // never is, so its alt can be the Item's title.
        caption:
          element
            .closest("figure")
            ?.querySelector("figcaption")
            ?.textContent?.trim() || element.alt,
        width: Number(element.getAttribute("width")) || undefined,
        height: Number(element.getAttribute("height")) || undefined,
      }),
    ),
  ];
  const seen = new Set<string>();
  const result: LightboxImage[] = [];
  for (const member of candidates) {
    const { element, src, width, height } = member;
    let source: URL;
    try {
      source = new URL(src, document.baseURI);
    } catch {
      continue;
    }
    if (
      source.origin !== document.location.origin ||
      (!source.pathname.startsWith("/media/") &&
        !source.pathname.startsWith("/archive/")) ||
      element.closest(excluded) ||
      seen.has(source.href)
    )
      continue;
    const anchor = element.closest("a");
    if (anchor && !imageOnlyLink(anchor)) continue;
    const rect = element.getBoundingClientRect();
    // Before pixels load (or after failure), this may only be the tiny alt-text
    // placeholder. It says nothing about the image's eventual rendered size.
    const rendered = element.naturalWidth
      ? Math.max(rect.width, rect.height)
      : 0;
    const declared = Math.max(width ?? 0, height ?? 0);
    if ((rendered > 0 && rendered < 200) || (declared > 0 && declared < 200))
      continue;
    seen.add(source.href);
    result.push({ ...member, src: source.href });
  }
  return result;
}

/** Whether a sharper copy than the shown one is stored: `media_variants: []`
 * means none (#131). */
export function hasVariants(image: LightboxImage | undefined) {
  return Boolean(image?.variants?.length);
}

/** An image's natural size: its declared size, else its largest stored
 * variant's (a grid lead's element may show a smaller one), else its decoded
 * size. Undefined while none is known. */
function naturalDimensions(image: LightboxImage) {
  if (image.width && image.height)
    return { width: image.width, height: image.height };
  const largest = largestVariant(image);
  if (largest) return { width: largest.width, height: largest.height };
  const element = image.element;
  if (element.naturalWidth && element.naturalHeight)
    return { width: element.naturalWidth, height: element.naturalHeight };
}

/** An image with no member yet, while an Item's set loads, takes a 16:9 frame. */
export function imageDimensions(image: LightboxImage | undefined) {
  if (!image) return { width: 640, height: 360 };
  const natural = naturalDimensions(image);
  if (natural) return natural;
  const rect = image.element.getBoundingClientRect();
  return { width: rect.width || 640, height: rect.height || 360 };
}

/** The space the Peek's chrome takes from the top and bottom of the view,
 * which the image clears (#130). */
export interface PeekBars {
  top: number;
  bottom: number;
}

/** Fits the image 20px clear of the view's edges and of the bars, never above
 * its natural size (#130). A size that is only a placeholder's may scale up. */
export function fittedRect(
  image: LightboxImage | undefined,
  viewportWidth: number,
  viewportHeight: number,
  bars: PeekBars = { top: 0, bottom: 0 },
) {
  const size = imageDimensions(image);
  const areaTop = bars.top + 20;
  const areaHeight = viewportHeight - areaTop - bars.bottom - 20;
  const scale = Math.min(
    (viewportWidth - 40) / size.width,
    areaHeight / size.height,
    image && naturalDimensions(image) ? 1 : Number.POSITIVE_INFINITY,
  );
  const width = size.width * scale;
  const height = size.height * scale;
  return {
    width,
    height,
    left: (viewportWidth - width) / 2,
    top: areaTop + (areaHeight - height) / 2,
  };
}

function largestVariant(image: LightboxImage) {
  return image.variants?.reduce<MediaVariant | undefined>(
    (largest, variant) =>
      !largest ||
      variant.width * variant.height > largest.width * largest.height
        ? variant
        : largest,
    undefined,
  );
}

export function originalSource(image: LightboxImage) {
  return largestVariant(image)?.url ?? image.src;
}
