import type { Locator, Page } from "@playwright/test";

/** A colour's WCAG relative luminance, from its 0–255 red, green and blue. */
export function luminance(rgb: number[]) {
  const [r, g, b] = rgb.map((channel) => {
    const c = channel / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/** The WCAG contrast ratio between two colours, from their 0–255 channels. */
export function contrast(first: number[], second: number[]) {
  const [light, dark] = [luminance(first), luminance(second)].sort(
    (a, b) => b - a,
  );
  return (light + 0.05) / (dark + 0.05);
}

/** The RGBA bytes of each PNG, as page.screenshot gives them, decoded in the
 * page, which has a PNG decoder. */
export function screenshotPixels(page: Page, ...pngs: Buffer[]) {
  return page.evaluate(
    (all) =>
      Promise.all(
        all.map(async (data) => {
          const bytes = Uint8Array.from(atob(data), (c) => c.charCodeAt(0));
          const bitmap = await createImageBitmap(new Blob([bytes]));
          const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
          const context = canvas.getContext("2d");
          context?.drawImage(bitmap, 0, 0);
          return (
            context?.getImageData(0, 0, bitmap.width, bitmap.height).data ??
            new Uint8ClampedArray()
          );
        }),
      ),
    pngs.map((png) => png.toString("base64")),
  );
}

/** How far an element's text stands off the nearest opaque surface behind
 * it, as a WCAG contrast ratio, with every ancestor's opacity applied. */
export async function textContrast(locator: Locator) {
  const { text, surface } = await locator.evaluate((element) => {
    const rgb = (value: string) => (value.match(/[\d.]+/g) ?? []).map(Number);
    let alpha = 1;
    for (let node: Element | null = element; node; node = node.parentElement)
      alpha *= Number(getComputedStyle(node).opacity);
    let surface: number[] = [];
    for (let node: Element | null = element; node; node = node.parentElement) {
      const [r, g, b, a = 1] = rgb(getComputedStyle(node).backgroundColor);
      if (a === 1) {
        surface = [r, g, b];
        break;
      }
    }
    const [r, g, b] = rgb(getComputedStyle(element).color);
    const text = [r, g, b].map(
      (channel, index) => channel * alpha + surface[index] * (1 - alpha),
    );
    return { text, surface };
  });
  return contrast(text, surface);
}

/** The worst WCAG contrast of an element's text over what composites behind
 * it on screen, for text over an image, where no opaque ancestor names the
 * surface. The text's box is screenshot with the text made transparent, and
 * every pixel of that backing is held against the text's colour, every
 * ancestor's opacity applied. */
export async function paintedTextContrast(locator: Locator) {
  const { box, color, alpha } = await locator.evaluate((element) => {
    let alpha = 1;
    for (let node: Element | null = element; node; node = node.parentElement)
      alpha *= Number(getComputedStyle(node).opacity);
    const color = getComputedStyle(element).color;
    const range = document.createRange();
    range.selectNodeContents(element);
    const { x, y, width, height } = range.getBoundingClientRect();
    (element as HTMLElement).style.setProperty(
      "color",
      "transparent",
      "important",
    );
    return { box: { x, y, width, height }, color, alpha };
  });
  const page = locator.page();
  const png = await page.screenshot({
    clip: {
      x: Math.ceil(box.x),
      y: Math.ceil(box.y),
      width: Math.floor(box.width) - 1,
      height: Math.floor(box.height) - 1,
    },
  });
  await locator.evaluate((element) =>
    (element as HTMLElement).style.removeProperty("color"),
  );
  const [pixels] = await screenshotPixels(page, png);
  const text = (color.match(/[\d.]+/g) ?? []).map(Number);
  let worst = Infinity;
  for (let i = 0; i < pixels.length; i += 4) {
    const surface = [pixels[i], pixels[i + 1], pixels[i + 2]];
    const ink = surface.map(
      (channel, c) => text[c] * alpha + channel * (1 - alpha),
    );
    worst = Math.min(worst, contrast(ink, surface));
  }
  return worst;
}
