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
        <TooltipBubble
          name={props.name}
          shortcut={props.shortcut}
          visualOnly={false}
        />
      </Show>
    </span>
  );
}

/**
 * A tooltip's bubble. A Tooltip draws it beside its control as the control's
 * `role="tooltip"`. A control whose group spaces it by its sibling controls,
 * where a Tooltip's wrapper would come between them, draws it inside itself
 * with the `has-tooltip` class and `visualOnly`: the bubble is then hidden from
 * assistive technology, so the control names itself with `aria-label`.
 */
export function TooltipBubble(props: {
  name: string;
  shortcut: string | undefined;
  visualOnly: boolean;
}) {
  return (
    <span
      class="tooltip-bubble"
      role={props.visualOnly ? undefined : "tooltip"}
      aria-hidden={props.visualOnly ? "true" : undefined}
    >
      <span>{props.name}</span>
      <Show when={props.shortcut}>{(shortcut) => <kbd>{shortcut()}</kbd>}</Show>
    </span>
  );
}

/**
 * Focuses a control the user didn't reach for, as a Peek's Close on opening,
 * without showing its Tooltip, which otherwise stays up for as long as focus
 * rests there. A hover still shows it, and so does focus the user moves (#219).
 */
export function focusQuietly(
  control: HTMLElement,
  options?: FocusOptions,
): void {
  control.setAttribute("data-quiet-tooltip", "");
  control.addEventListener(
    "blur",
    () => control.removeAttribute("data-quiet-tooltip"),
    { once: true },
  );
  control.focus(options);
  if (document.activeElement !== control)
    control.removeAttribute("data-quiet-tooltip");
}
