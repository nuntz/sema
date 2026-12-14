import { createSignal, For, type JSX, Show } from "solid-js";
import { Icon } from "../components/Icon";
import { focusQuietly, TooltipBubble } from "../components/Tooltip";

/**
 * A Peek's `?` card and its toggle, the image Peek's and the video Peek's
 * (#218, #219). Opening it focuses its close button; closing it hands focus
 * back to the control in `dialog()` that had it, or to `fallback()` when that
 * control has gone or `keeps` refuses it.
 */
export function createPeekHelp(options: {
  dialog(): HTMLElement;
  fallback(): HTMLElement;
  /** Whether focus may return to this control, such as not to the player. */
  keeps?(control: HTMLElement): boolean;
}) {
  const [open, setOpen] = createSignal(false);
  let close: HTMLButtonElement | undefined;
  let back: HTMLElement | undefined;
  const show = (next: boolean) => {
    if (next === open()) return;
    if (next) {
      const active = document.activeElement;
      back =
        active instanceof HTMLElement &&
        options.dialog().contains(active) &&
        (options.keeps?.(active) ?? true)
          ? active
          : undefined;
      setOpen(true);
      if (close) focusQuietly(close);
      return;
    }
    setOpen(false);
    const target = back?.isConnected ? back : options.fallback();
    back = undefined;
    focusQuietly(target, { preventScroll: true });
  };
  /** The card, while it is open: a description list, so each key is read
   * with its action (#218). */
  const Card = (props: {
    /** What the card is, as "Image keyboard help". */
    label: string;
    heading: JSX.Element;
    bindings: readonly (readonly [string, string])[];
  }) => (
    <Show when={open()}>
      <section class="lb-help" aria-label={props.label}>
        <header>
          <span>{props.heading}</span>
          <button
            ref={close}
            type="button"
            class="lb-control has-tooltip"
            aria-label={`Close ${props.label.toLowerCase()}`}
            onClick={() => show(false)}
          >
            <Icon name="close" />
            <TooltipBubble name="Close" shortcut="Esc" visualOnly />
          </button>
        </header>
        <dl>
          <For each={props.bindings}>
            {([key, label]) => (
              <div>
                <dt>
                  <kbd>{key}</kbd>
                </dt>
                <dd>{label}</dd>
              </div>
            )}
          </For>
        </dl>
      </section>
    </Show>
  );
  return {
    open,
    show,
    Card,
    /** The card's close button, while it is open. */
    closeButton: () => (close?.isConnected ? close : undefined),
  };
}
