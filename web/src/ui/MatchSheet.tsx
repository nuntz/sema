import { onCleanup, onMount, Show, untrack } from "solid-js";
import { Portal } from "solid-js/web";
import { Icon } from "../components/Icon";
import { feedbackEligibility } from "../feedback";
import { gridSourceName, headlineText } from "../grid-display";
import type { Item } from "../types";
import { relativeTime } from "./Grid";
import { keepTabInside } from "./sheet-focus";
import { useSheetDrag } from "./use-sheet-drag";

/** The grid's action sheet for a result or Similar cell, which a long press
 * opens under touch in place of the cell's hover action row (#147 D11, #151):
 * Boost, Bury, Keep, Similar and Copy link. It looks and behaves as the grid's
 * sheet does: its first row takes focus, Tab stays inside, Escape, the scrim
 * or a drag by its grabber closes it, and focus returns to `returnFocus`. A
 * row closes it before it acts. It slides in only if `mayAnimate` allows as
 * it opens, decided once so the skipped entrance never restarts. */
export function MatchSheet(props: {
  item: Item;
  /** In a Search Archive section, whose Items are Kept. */
  archive: boolean;
  returnFocus?: HTMLElement;
  mayAnimate(): boolean;
  onClose(): void;
  onSignal(value: -1 | 0 | 1): void;
  onHeart(): void;
  onSimilar(): void;
  onCopy(): void;
}) {
  let panel!: HTMLElement;
  let scrimPressed = false;
  const instant = !untrack(props.mayAnimate);
  const drag = useSheetDrag({
    panel: () => panel,
    onDismiss: () => props.onClose(),
    handle: (target) =>
      target instanceof Element &&
      target.closest(".sheet-handle, .action-sheet > header") !== null,
  });
  const run = (action: () => void) => {
    props.onClose();
    action();
  };
  const item = () => props.item;
  const bury = () => feedbackEligibility(item(), props.archive).bury;

  onMount(() => {
    panel
      .querySelector<HTMLButtonElement>("button:not(:disabled)")
      ?.focus({ preventScroll: true });
    const keydown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopImmediatePropagation();
        props.onClose();
      } else keepTabInside(panel, event);
    };
    document.addEventListener("keydown", keydown, true);
    onCleanup(() => {
      document.removeEventListener("keydown", keydown, true);
      if (props.returnFocus?.isConnected)
        props.returnFocus.focus({ preventScroll: true });
    });
  });

  return (
    <Portal>
      <div
        class="action-sheet-layer match-sheet-layer"
        role="presentation"
        data-instant={instant ? "" : undefined}
        onPointerDown={(event) => {
          scrimPressed = event.target === event.currentTarget;
        }}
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
          class="action-sheet refined-sheet"
          classList={{ "sheet-dragging": drag.dragging() }}
          role="dialog"
          aria-modal="true"
          aria-label={`Actions for ${item().title}`}
          style={{ transform: `translateY(${drag.offset()}px)` }}
          onPointerDown={drag.onPointerDown}
          onPointerMove={drag.onPointerMove}
          onPointerUp={drag.onPointerUp}
          onPointerCancel={drag.onPointerCancel}
        >
          <i class="sheet-handle" aria-hidden="true" />
          <header>
            <strong>{headlineText(item().title)}</strong>
            <span>
              {gridSourceName(item())} · {relativeTime(item().published_ts)}
            </span>
          </header>
          <button
            type="button"
            classList={{ selected: item().signal === 1 }}
            onClick={() =>
              run(() => props.onSignal(item().signal === 1 ? 0 : 1))
            }
          >
            <Icon name="boost" size={20} />
            Boost
            <Show when={item().signal === 1}>
              <span class="sheet-signal-on">on</span>
            </Show>
          </button>
          <button
            type="button"
            classList={{ selected: item().signal === -1 }}
            disabled={!bury()}
            aria-label={bury() ? "Bury" : "Kept items can't be buried"}
            onClick={() =>
              run(() => props.onSignal(item().signal === -1 ? 0 : -1))
            }
          >
            <Icon name="bury" size={20} />
            Bury
            <Show when={item().signal === -1}>
              <span class="sheet-signal-on">on</span>
            </Show>
          </button>
          <button
            type="button"
            classList={{ selected: item().hearted }}
            onClick={() => run(props.onHeart)}
          >
            <Icon name="keep" size={20} filled={item().hearted} />
            {item().hearted ? "Kept" : "Keep"}
          </button>
          <button type="button" onClick={() => run(props.onSimilar)}>
            <Icon name="similar" size={20} />
            Similar
          </button>
          <button type="button" onClick={() => run(props.onCopy)}>
            <Icon name="copy-link" size={20} />
            Copy link
          </button>
        </section>
      </div>
    </Portal>
  );
}
