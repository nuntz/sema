import { type JSX, onCleanup, onMount } from "solid-js";

/**
 * The grid header's More from 724px (#192): a menu under its button, as the
 * header's other menus are, holding what the header's fit moved into More. It
 * owns focus while open: its first item takes focus, the arrow keys, Home and
 * End move between items, and Escape closes it and returns focus to the More
 * button. Tab and a press outside it close it and leave focus where it goes.
 * An Overlay opened over it, such as keyboard help or Search, owns the keys
 * and presses until it closes, so its Escape doesn't close More underneath.
 */
export function MoreMenu(props: {
  label: string;
  /** The button that opened it, whose presses toggle it rather than close it. */
  anchor(): HTMLElement | undefined;
  /** How many Overlays are open: one more than when it opened means one sits
   * over it. */
  overlayDepth(): number;
  onClose(restoreFocus: boolean): void;
  children: JSX.Element;
}) {
  let menu!: HTMLDivElement;
  const items = () => [
    ...menu.querySelectorAll<HTMLElement>('[role^="menuitem"]'),
  ];
  const focusItem = (index: number) => {
    const all = items();
    all.at(index % all.length)?.focus({ preventScroll: true });
  };
  onMount(() => {
    const frame = requestAnimationFrame(() => focusItem(0));
    const depth = props.overlayDepth();
    const covered = () => props.overlayDepth() > depth;
    const keydown = (event: KeyboardEvent) => {
      if (covered()) return;
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopImmediatePropagation();
        props.onClose(true);
        return;
      }
      if (event.key === "Tab") {
        props.onClose(false);
        return;
      }
      if (!menu.contains(document.activeElement)) return;
      const index = items().indexOf(document.activeElement as HTMLElement);
      const count = items().length;
      if (event.key === "ArrowDown") focusItem(index + 1);
      else if (event.key === "ArrowUp")
        focusItem(index < 0 ? -1 : index - 1 + count);
      else if (event.key === "Home") focusItem(0);
      else if (event.key === "End") focusItem(-1);
      else return;
      event.preventDefault();
      event.stopImmediatePropagation();
    };
    const pointerdown = (event: PointerEvent) => {
      if (covered()) return;
      const target = event.target as Node;
      if (menu.contains(target) || props.anchor()?.contains(target)) return;
      props.onClose(false);
    };
    document.addEventListener("keydown", keydown, true);
    document.addEventListener("pointerdown", pointerdown, true);
    onCleanup(() => {
      cancelAnimationFrame(frame);
      document.removeEventListener("keydown", keydown, true);
      document.removeEventListener("pointerdown", pointerdown, true);
    });
  });
  return (
    <div
      ref={menu}
      class="header-more-menu"
      role="menu"
      aria-label={props.label}
    >
      {props.children}
    </div>
  );
}
