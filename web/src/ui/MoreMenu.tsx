import { type JSX, onCleanup, onMount } from "solid-js";

/**
 * The grid header's More from 724px (#192): a menu under its button, as the
 * header's other menus are, holding what the header's fit moved into More. It
 * owns focus while open: its first item takes focus, the arrow keys, Home and
 * End move between items, and Escape closes it and returns focus to the More
 * button. Tab and a press outside it close it and leave focus where it goes.
 */
export function MoreMenu(props: {
  label: string;
  /** The button that opened it, whose presses toggle it rather than close it. */
  anchor(): HTMLElement | undefined;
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
    const keydown = (event: KeyboardEvent) => {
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
