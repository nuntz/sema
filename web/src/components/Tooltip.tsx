import { type JSX, Show } from "solid-js";

export function Tooltip(props: {
  name: string;
  shortcut?: string;
  disabled?: boolean;
  align?: "start" | "center" | "end";
  children: JSX.Element;
}) {
  return (
    <span
      class="tooltip-wrap"
      classList={{
        "tooltip-start": props.align === "start",
        "tooltip-end": props.align === "end",
      }}
    >
      {props.children}
      <Show when={!props.disabled}>
        <span class="tooltip-bubble" role="tooltip">
          <span>{props.name}</span>
          <Show when={props.shortcut}>
            {(shortcut) => <kbd>{shortcut()}</kbd>}
          </Show>
        </span>
      </Show>
    </span>
  );
}

/**
 * A tooltip drawn inside its control, which takes the `has-tooltip` class:
 * for a control whose group spaces it by its sibling controls, where a
 * Tooltip's wrapper would come between them. The bubble is visual only, so the
 * control names itself with `aria-label`.
 */
export function TooltipBubble(props: { name: string; shortcut: string }) {
  return (
    <span class="tooltip-bubble" aria-hidden="true">
      <span>{props.name}</span>
      <kbd>{props.shortcut}</kbd>
    </span>
  );
}
