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
 * one is left live and its other children go inert instead, those it mounts
 * later, such as an error banner, included, unless they stay live too. The
 * returned function gives each element back the inert it had, once; a
 * surface handed the page, such as a Flip's reader, mounts after it. */
export function inertOutside(...keep: Element[]): () => void {
  const live = "[data-stays-live]";
  const previous = new Map<HTMLElement, boolean>();
  const observer = new MutationObserver((records) => {
    for (const record of records)
      for (const node of record.addedNodes)
        if (node instanceof Element) cover(node);
  });
  const cover = (child: Element) => {
    if (
      !(child instanceof HTMLElement) ||
      keep.includes(child) ||
      child.matches(live) ||
      previous.has(child)
    )
      return;
    if (
      keep.some((element) => child.contains(element)) ||
      child.querySelector(live)
    ) {
      walk(child);
      return;
    }
    previous.set(child, child.inert);
    child.inert = true;
  };
  const walk = (parent: Element) => {
    observer.observe(parent, { childList: true });
    for (const child of parent.children) cover(child);
  };
  walk(document.body);
  return () => {
    observer.disconnect();
    for (const [element, inert] of previous) element.inert = inert;
    previous.clear();
  };
}
