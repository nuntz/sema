import type { Locator } from "@playwright/test";

/** How far an element's text stands off the nearest opaque surface behind
 * it, as a WCAG contrast ratio, with every ancestor's opacity applied. */
export function textContrast(locator: Locator) {
  return locator.evaluate((element) => {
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
    const luminance = (color: number[]) => {
      const [lr, lg, lb] = color.map((channel) => {
        const c = channel / 255;
        return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
      });
      return 0.2126 * lr + 0.7152 * lg + 0.0722 * lb;
    };
    const [light, dark] = [luminance(text), luminance(surface)].sort(
      (a, b) => b - a,
    );
    return (light + 0.05) / (dark + 0.05);
  });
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
  return page.evaluate(
    async ({ data, color, alpha }) => {
      const bytes = Uint8Array.from(atob(data), (c) => c.charCodeAt(0));
      const bitmap = await createImageBitmap(new Blob([bytes]));
      const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
      const context = canvas.getContext("2d");
      context?.drawImage(bitmap, 0, 0);
      const pixels =
        context?.getImageData(0, 0, bitmap.width, bitmap.height).data ?? [];
      const text = (color.match(/[\d.]+/g) ?? []).map(Number);
      const luminance = (rgb: number[]) => {
        const [lr, lg, lb] = rgb.map((channel) => {
          const c = channel / 255;
          return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
        });
        return 0.2126 * lr + 0.7152 * lg + 0.0722 * lb;
      };
      let worst = Infinity;
      for (let i = 0; i < pixels.length; i += 4) {
        const surface = [pixels[i], pixels[i + 1], pixels[i + 2]];
        const ink = surface.map(
          (channel, c) => text[c] * alpha + channel * (1 - alpha),
        );
        const [light, dark] = [luminance(ink), luminance(surface)].sort(
          (a, b) => b - a,
        );
        worst = Math.min(worst, (light + 0.05) / (dark + 0.05));
      }
      return worst;
    },
    { data: png.toString("base64"), color, alpha },
  );
}
