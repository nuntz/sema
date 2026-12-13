import { type JSX, onCleanup, onMount, Show, untrack } from "solid-js";
import { Portal } from "solid-js/web";
import { relativeTime } from "../clock";
import { Icon } from "../components/Icon";
import { gridSourceName, headlineText } from "../grid-display";
import { keptBuryLabel, type SignalValue } from "../signal-feedback";
import type { Item } from "../types";
import { keepTabInside, underKeyboardHelp } from "./sheet-focus";
import { useSheetDrag } from "./use-sheet-drag";

/** The action sheet for one Item: the grid's, which a long press, More or
 * the context-menu key opens on a cell, and a result's or Similar cell's,
 * which a long press opens under touch in place of its action row (#147
 * D11). One sheet, so the two behave alike: its first row takes focus, Tab
 * stays inside, Escape, a tap on the scrim or a drag closes it, and focus
 * returns to `returnFocus`. A row closes it before it acts.
 *
 * Its Boost and Bury follow the grid's rules through `eligible`: an Item that
 * takes no Signal, as in the Archive, shows neither, and a Kept Item's Bury is
 * disabled. It slides in only if `mayAnimate` allows as it opens, decided
 * once so the skipped entrance never restarts. */
export function ItemSheet(props: {
  item: Item;
  /** Whether the Item takes a Signal at all, and a Bury. */
  eligible: { signal: boolean; bury: boolean };
  mayAnimate(): boolean;
  returnFocus(): HTMLElement | null | undefined;
  onClose(): void;
  onSignal(value: SignalValue): void;
  onHeart(): void;
  onSimilar(): void;
  onCopy(): void;
  /** The Item's Reason, the sheet's first line where it has one (#181). */
  reason: string | undefined;
  /** Leads the header's second line, such as a Story's Source count. */
  context?: JSX.Element;
  /** Rows above Boost, such as a Story's headlines and the Peek. */
  lead?: JSX.Element;
  /** Rows between Similar and Bury, such as Show only. */
  middle?: JSX.Element;
  /** Rows after Copy link, such as Send. */
  tail?: JSX.Element;
}) {
  let panel!: HTMLElement;
  let scrimPressed = false;
  const instant = !untrack(props.mayAnimate);
  const drag = useSheetDrag({
    panel: () => panel,
    onDismiss: () => props.onClose(),
    // The sheet scrolls in a short window, and a Story's headlines scroll
    // inside it: a drag waits until whichever holds the finger is at its top.
    scrollTop: (target) =>
      target instanceof Element
        ? target.closest<HTMLElement>(".sheet-headlines")?.scrollTop ||
          panel.scrollTop
        : undefined,
  });
  const item = () => props.item;
  const run = (action: () => void) => {
    props.onClose();
    action();
  };
  // A Signal lands two frames after the sheet closes, so the cell's marker
  // changes where the user can see it.
  const signal = (value: SignalValue) =>
    run(() =>
      requestAnimationFrame(() =>
        requestAnimationFrame(() => props.onSignal(value)),
      ),
    );

  onMount(() => {
    panel
      .querySelector<HTMLButtonElement>("button:not(:disabled)")
      ?.focus({ preventScroll: true });
    // A row acts only on a press that starts inside the sheet (#177). A long
    // press opens it under the finger, and that press's release, which began
    // on the cell, clicks whichever row rose under it. A release whose press
    // the sheet never saw marks the next click stale; a press anywhere or a
    // key clears it, and a key's click, with no press at all, acts.
    const seen = new Set<number>();
    let stale = false;
    const pointerdown = (event: PointerEvent) => {
      seen.add(event.pointerId);
      stale = !panel.contains(event.target as Node);
    };
    const pointerup = (event: PointerEvent) => {
      if (!seen.delete(event.pointerId)) stale = true;
    };
    const key = () => {
      stale = false;
    };
    const click = (event: MouseEvent) => {
      if (!stale) return;
      stale = false;
      event.preventDefault();
      event.stopPropagation();
    };
    const capture = { capture: true };
    document.addEventListener("pointerdown", pointerdown, capture);
    document.addEventListener("pointerup", pointerup, capture);
    document.addEventListener("pointercancel", pointerup, capture);
    document.addEventListener("keydown", key, capture);
    panel.addEventListener("click", click, capture);
    onCleanup(() => {
      document.removeEventListener("pointerdown", pointerdown, capture);
      document.removeEventListener("pointerup", pointerup, capture);
      document.removeEventListener("pointercancel", pointerup, capture);
      document.removeEventListener("keydown", key, capture);
      panel.removeEventListener("click", click, capture);
    });
    const keydown = (event: KeyboardEvent) => {
      if (underKeyboardHelp()) return;
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopImmediatePropagation();
        props.onClose();
      } else keepTabInside(panel, event);
    };
    document.addEventListener("keydown", keydown, true);
    onCleanup(() => {
      document.removeEventListener("keydown", keydown, true);
      const target = props.returnFocus();
      if (target?.isConnected) target.focus({ preventScroll: true });
    });
  });

  return (
    <Portal>
      <div
        class="action-sheet-layer item-sheet-layer"
        role="presentation"
        data-instant={instant ? "" : undefined}
        onPointerDown={(event) => {
          scrimPressed = event.target === event.currentTarget;
        }}
        // Closing on the press handed the rest of the tap to whatever lay
        // under the scrim, such as a cell, which opened its reader (#147).
        // A native listener, so iOS treats the layer as clickable.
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
            <Show when={props.reason}>
              <p class="sheet-reason">{props.reason}</p>
            </Show>
            <strong>{headlineText(item().title)}</strong>
            <span>
              {props.context}
              {gridSourceName(item())} · {relativeTime(item().published_ts)}
            </span>
          </header>
          {props.lead}
          <Show when={props.eligible.signal}>
            <button
              type="button"
              classList={{ selected: item().signal === 1 }}
              onClick={() => signal(item().signal === 1 ? 0 : 1)}
            >
              <Icon name="boost" size={20} />
              Boost
              <Show when={item().signal === 1}>
                <span class="sheet-signal-on">on</span>
              </Show>
            </button>
          </Show>
          <button type="button" onClick={() => run(props.onSimilar)}>
            <Icon name="similar" size={20} />
            Similar
          </button>
          {props.middle}
          <Show when={props.eligible.signal}>
            <button
              type="button"
              classList={{ selected: item().signal === -1 }}
              disabled={!props.eligible.bury}
              aria-label={props.eligible.bury ? "Bury" : keptBuryLabel}
              onClick={() => {
                if (props.eligible.bury) signal(item().signal === -1 ? 0 : -1);
              }}
            >
              <Icon name="bury" size={20} />
              Bury
              <Show when={item().signal === -1}>
                <span class="sheet-signal-on">on</span>
              </Show>
            </button>
          </Show>
          <button
            type="button"
            classList={{ selected: item().hearted }}
            onClick={() => run(props.onHeart)}
          >
            <Icon name="keep" size={20} filled={item().hearted} />
            {item().hearted ? "Kept" : "Keep"}
          </button>
          <button type="button" onClick={() => run(props.onCopy)}>
            <Icon name="copy-link" size={20} />
            Copy link
          </button>
          {props.tail}
        </section>
      </div>
    </Portal>
  );
}
