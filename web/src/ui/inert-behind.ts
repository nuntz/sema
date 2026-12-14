/** Makes every element child of `shell` that comes before `cover` inert, and
 * keeps the children mounted later, such as an error banner, inert too, until
 * the returned function lifts it and gives each child back the inert it had.
 * What comes after `cover`, the Overlays opened over it, stays live. */
export function inertBehind(shell: HTMLElement, cover: Element): () => void {
  const previous = new Map<HTMLElement, boolean>();
  const inertChildren = () => {
    for (const child of shell.children) {
      if (child === cover) break;
      if (!(child instanceof HTMLElement) || previous.has(child)) continue;
      previous.set(child, child.inert);
      child.inert = true;
    }
  };
  inertChildren();
  const observer = new MutationObserver(inertChildren);
  observer.observe(shell, { childList: true });
  return () => {
    observer.disconnect();
    for (const [child, inert] of previous) child.inert = inert;
  };
}

/** Makes every element in the page inert except `keep`, what holds them, and
 * what is marked `data-stays-live` (the notice stack and its live regions, so
 * a toast that arrives over a Peek is seen and spoken, #218): an ancestor of
 * one is left live and its other children go inert instead. The returned
 * function gives each element back the inert it had. */
export function inertOutside(...keep: Element[]): () => void {
  const kept = [
    ...keep,
    ...document.body.querySelectorAll("[data-stays-live]"),
  ];
  const previous = new Map<HTMLElement, boolean>();
  const walk = (parent: Element) => {
    for (const child of parent.children) {
      if (!(child instanceof HTMLElement) || kept.includes(child)) continue;
      if (kept.some((element) => child.contains(element))) {
        walk(child);
        continue;
      }
      previous.set(child, child.inert);
      child.inert = true;
    }
  };
  walk(document.body);
  return () => {
    for (const [element, inert] of previous) element.inert = inert;
  };
}
