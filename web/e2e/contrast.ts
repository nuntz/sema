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
