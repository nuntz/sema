import {
  createEffect,
  createSignal,
  For,
  on,
  onCleanup,
  onMount,
  Show,
} from "solid-js";
import { Icon } from "../components/Icon";
import { focusQuietly, TooltipBubble } from "../components/Tooltip";
import type { Item } from "../types";
import { inertOutside } from "./inert-behind";
import { isVideoToggleKey } from "./keyboard";
import { videoPeekBindings } from "./lightbox-keys";
import { closeOverlay, keyOwnership, pushOverlay } from "./overlay-history";

/**
 * The Peek around a stage-mounted video. It lends dialog semantics to the
 * stage's layer, which also holds the player, so dismissing the Peek can Dock
 * the player without moving, and so reloading, its iframe.
 */
export function VideoPeek(props: {
  item: Item;
  layer(): HTMLElement;
  /** Lends this Peek's way out, a close or a Flip, to the Stage's scrim and
   * strip while the Peek is up. */
  provideLeave(leave: ((how: { flip: boolean }) => void) | undefined): void;
  stage(): HTMLElement;
  state(): string;
  onDismiss(): void;
  onFlip(): void;
  /** Pause or resume the player, as Space does on YouTube. */
  onToggle(): void;
}) {
  let dialog!: HTMLElement;
  let closing = false;
  // The `?` card, as the image Peek's: opening it focuses its close button,
  // and closing it hands focus back to what had it, or to the dialog (#219).
  const [help, setHelp] = createSignal(false);
  let helpClose: HTMLButtonElement | undefined;
  let helpReturn: HTMLElement | undefined;
  const showHelp = (open: boolean) => {
    if (open === help()) return;
    if (open) {
      const active = document.activeElement;
      helpReturn =
        active instanceof HTMLElement &&
        dialog.contains(active) &&
        !(active instanceof HTMLIFrameElement)
          ? active
          : undefined;
      setHelp(true);
      if (helpClose) focusQuietly(helpClose);
      return;
    }
    setHelp(false);
    const target = helpReturn?.isConnected ? helpReturn : dialog;
    helpReturn = undefined;
    focusQuietly(target, { preventScroll: true });
  };
  const returnFocus = () => {
    // YouTube's cross-origin controls cannot forward Escape. Once playback
    // settles (or the pointer leaves), return its keyboard to the Peek.
    const active = document.activeElement;
    if (
      !closing &&
      keyOwnership().owner === "lightbox" &&
      document.visibilityState !== "hidden" &&
      !document.fullscreenElement &&
      active instanceof HTMLIFrameElement &&
      props.stage().contains(active)
    )
      dialog.focus({ preventScroll: true });
  };
  // Closes the Peek, which Docks or stops its video, or Flips it to the reader.
  const leave = ({ flip }: { flip: boolean }) => {
    if (closing) return;
    closing = true;
    closeOverlay("lightbox");
    if (flip) props.onFlip();
    else props.onDismiss();
  };
  createEffect(
    on(
      props.state,
      (state) => {
        if (state === "playing" || state === "paused" || state === "ended")
          returnFocus();
      },
      { defer: true },
    ),
  );
  createEffect(() => {
    dialog?.setAttribute("aria-label", props.item.title);
  });
  onMount(() => {
    dialog = props.layer();
    const stage = props.stage();
    const previous = document.activeElement;
    dialog.classList.add("lb-overlay", "video-peek");
    dialog.setAttribute("role", "dialog");
    dialog.setAttribute("aria-modal", "true");
    dialog.setAttribute("aria-label", props.item.title);
    dialog.tabIndex = 0;
    // The notice stack stays live, so a toast shows and is spoken (#218).
    const liftInert = inertOutside(dialog, stage);
    const overflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    pushOverlay("lightbox", () => leave({ flip: false }));
    dialog.focus();
    // Cross-origin controls own their keys; Shift+Tab can return to this dialog.
    const key = (event: KeyboardEvent) => {
      if (
        keyOwnership().owner !== "lightbox" ||
        event.defaultPrevented ||
        event.isComposing ||
        event.ctrlKey ||
        event.metaKey ||
        event.altKey
      )
        return;
      if (event.key === "?") {
        event.preventDefault();
        event.stopImmediatePropagation();
        showHelp(!help());
      }
      // The ? card is part of the Peek, so Escape closes it first.
      if (event.key === "Escape" && help()) {
        event.preventDefault();
        event.stopImmediatePropagation();
        showHelp(false);
        return;
      }
      if (["Escape", "i", "o"].includes(event.key)) {
        event.preventDefault();
        event.stopImmediatePropagation();
        leave({ flip: event.key === "o" });
      }
      if (isVideoToggleKey(event)) {
        event.preventDefault();
        event.stopImmediatePropagation();
        if (!event.repeat) props.onToggle();
      }
      if (event.key === "Tab") {
        const controls = [
          dialog,
          ...stage.querySelectorAll<HTMLElement>(
            ".video-dock-strip button, .video-embed :is(iframe, a)",
          ),
          ...(helpClose?.isConnected ? [helpClose] : []),
        ];
        const index = controls.indexOf(document.activeElement as HTMLElement);
        event.preventDefault();
        controls[
          (index + (event.shiftKey ? -1 : 1) + controls.length) %
            controls.length
        ]?.focus();
      }
    };
    props.provideLeave(leave);
    window.addEventListener("keydown", key, true);
    document.addEventListener("fullscreenchange", returnFocus);
    stage.addEventListener("pointerleave", returnFocus);
    onCleanup(() => {
      closing = true;
      props.provideLeave(undefined);
      window.removeEventListener("keydown", key, true);
      document.removeEventListener("fullscreenchange", returnFocus);
      stage.removeEventListener("pointerleave", returnFocus);
      closeOverlay("lightbox");
      dialog.classList.remove("lb-overlay", "video-peek");
      for (const name of ["role", "aria-modal", "aria-label", "tabindex"])
        dialog.removeAttribute(name);
      liftInert();
      document.body.style.overflow = overflow;
      if (previous instanceof HTMLElement && previous.isConnected)
        previous.focus({ preventScroll: true });
    });
  });
  return (
    <Show when={help()}>
      <section class="lb-help" aria-label="Video keyboard help">
        <header>
          <span>VIDEO</span>
          <button
            ref={helpClose}
            type="button"
            class="lb-control has-tooltip"
            aria-label="Close video keyboard help"
            onClick={() => showHelp(false)}
          >
            <Icon name="close" />
            <TooltipBubble name="Close" shortcut="Esc" visualOnly />
          </button>
        </header>
        {/* A description list, so each key is read with its action (#218). */}
        <dl>
          <For each={videoPeekBindings}>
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
}
