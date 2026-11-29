import { type JSX, onCleanup, onMount } from "solid-js";
import { Portal } from "solid-js/web";
import { Icon } from "../components/Icon";
import { useSheetDrag } from "./use-sheet-drag";

/** A phone action sheet opened from the grid header, such as the filter sheet
 * and the More sheet (#111). It drags down by its grabber and header to
 * dismiss, while its rows keep vertical panning (#110). It owns focus while
 * open: focus moves to its close button, Tab stays inside it, and Escape or a
 * scrim tap closes it and returns focus to `returnFocus`, or to what had
 * focus before it opened. With `mayAnimate`, it is an occasional surface: it
 * slides in only if that allows motion when it opens, and otherwise appears in
 * place, decided once at mount so the skipped entrance never restarts. */
export function HeaderSheet(props: {
  class: string;
  label: string;
  title: string;
  closeLabel: string;
  returnFocus?(): HTMLElement | undefined;
  mayAnimate?(): boolean;
  onClose(): void;
  children: JSX.Element;
}) {
  let panel: HTMLElement | undefined;
  let closeButton: HTMLButtonElement | undefined;
  let scrimPressed = false;
  const previousFocus = document.activeElement;
  const instant = props.mayAnimate ? !props.mayAnimate() : false;
  const drag = useSheetDrag({
    panel: () => panel,
    onDismiss: () => props.onClose(),
    // The rows scroll; the sheet drags only by its grabber and header.
    handle: (target) =>
      target instanceof Element &&
      target.closest(".sheet-handle, .action-sheet > header") !== null,
  });
  onMount(() => {
    closeButton?.focus();
    const keydown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopImmediatePropagation();
        props.onClose();
      } else if (event.key === "Tab") {
        const buttons = Array.from(
          panel?.querySelectorAll<HTMLButtonElement>("button:not(:disabled)") ??
            [],
        );
        const first = buttons[0],
          last = buttons.at(-1);
        const inside = panel?.contains(document.activeElement);
        if (event.shiftKey && (!inside || document.activeElement === first)) {
          event.preventDefault();
          last?.focus();
        } else if (
          !event.shiftKey &&
          (!inside || document.activeElement === last)
        ) {
          event.preventDefault();
          first?.focus();
        }
      }
    };
    document.addEventListener("keydown", keydown, true);
    onCleanup(() => {
      document.removeEventListener("keydown", keydown, true);
      const target = props.returnFocus?.() ?? previousFocus;
      if (target instanceof HTMLElement && target.isConnected)
        target.focus({ preventScroll: true });
    });
  });
  return (
    <Portal>
      <div
        class="action-sheet-layer"
        role="presentation"
        data-instant={instant ? "" : undefined}
        onPointerDown={(event) => {
          scrimPressed = event.target === event.currentTarget;
        }}
        // Closing on the press would hand the rest of the tap to whatever lies
        // under the scrim, taking focus from More. A native listener, so iOS
        // treats the layer as clickable.
        on:click={(event) => {
          if (scrimPressed && event.target === event.currentTarget)
            props.onClose();
          scrimPressed = false;
        }}
      >
        <div
          class="sheet-scrim-visual"
          aria-hidden="true"
          style={{ opacity: drag.scrimOpacity() }}
        />
        <section
          ref={panel}
          class={`action-sheet header-sheet ${props.class}`}
          classList={{ "sheet-dragging": drag.dragging() }}
          role="dialog"
          aria-modal="true"
          aria-label={props.label}
          style={{ transform: `translateY(${drag.offset()}px)` }}
          onPointerDown={drag.onPointerDown}
          onPointerMove={drag.onPointerMove}
          onPointerUp={drag.onPointerUp}
          onPointerCancel={drag.onPointerCancel}
        >
          <i class="sheet-handle" aria-hidden="true" />
          <header>
            <strong>{props.title}</strong>
            <button
              ref={closeButton}
              type="button"
              aria-label={props.closeLabel}
              onClick={() => props.onClose()}
            >
              <Icon name="close" size={20} />
            </button>
          </header>
          {props.children}
        </section>
      </div>
    </Portal>
  );
}
