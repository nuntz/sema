import { createSignal } from "solid-js";

const STEPS: Record<string, number> = {
  ArrowLeft: -1,
  ArrowUp: -1,
  ArrowRight: 1,
  ArrowDown: 1,
};

/**
 * A segment group (order, Window) is one Tab stop. Its tab index rests on the
 * selected segment and follows focus while the keyboard is inside, so Tab
 * enters on the selected segment and the next Tab leaves the group. The arrow
 * keys, Home and End move focus between the segments that aren't locked and
 * select nothing; Enter or Space, the button's own click, selects.
 */
export function createSegmentGroup<T>(selected: () => T) {
  const [focused, setFocused] = createSignal<{ value: T }>();
  return {
    tabIndex: (value: T) =>
      (focused()?.value ?? selected()) === value ? 0 : -1,
    onFocus: (value: T) => setFocused({ value }),
    onFocusOut(event: FocusEvent & { currentTarget: HTMLElement }) {
      if (!event.currentTarget.contains(event.relatedTarget as Node | null))
        setFocused(undefined);
    },
    onKeyDown(event: KeyboardEvent & { currentTarget: HTMLElement }) {
      if (event.altKey || event.ctrlKey || event.metaKey) return;
      const segments = [
        ...event.currentTarget.querySelectorAll<HTMLButtonElement>(
          '[role="radio"]',
        ),
      ].filter((segment) => !segment.disabled);
      const index = segments.indexOf(event.target as HTMLButtonElement);
      if (index < 0) return;
      const last = segments.length - 1;
      let next: number;
      if (event.key === "Home") next = 0;
      else if (event.key === "End") next = last;
      else if (event.key in STEPS)
        next = (index + STEPS[event.key] + segments.length) % segments.length;
      else return;
      // The grid moves the Cursor on the same arrows unless they're taken here.
      event.preventDefault();
      segments[next].focus();
    },
  };
}
