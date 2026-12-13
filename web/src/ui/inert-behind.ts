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
