import {
  createEffect,
  createMemo,
  createSignal,
  For,
  on,
  onCleanup,
  onMount,
  Show,
} from "solid-js";
import { Icon } from "../components/Icon";
import { coarsePointerQuery } from "../input-modality";
import { SIMILAR_FAILED, similarAnnouncement } from "../search";
import type { SignalValue } from "../signal-feedback";
import type { Item } from "../types";
import { phoneViewportQuery } from "../viewport";
import { controlKeepsKey, isEditingTarget } from "./keyboard";
import { lastKnown } from "./last-known";
import { MatchCell } from "./MatchCell";
import { focusMatchCell, openMatchByKey, stepMatch } from "./match-keys";
import { PEEK_EASING, PEEK_GROW_MS } from "./peek-motion";
import { keepTabInside } from "./sheet-focus";
import { useSheetDrag } from "./use-sheet-drag";

/** The Similar Overlay: the Items closest to `source`, over the grid, Search
 * or the reader (#147 D9–D11, #151). It owns focus while open: focus moves
 * into it, Tab stays inside, and however it closes, focus returns to what
 * had it when Similar opened, through any walk.
 *
 * It moves like the Peek (D9): it enters and leaves in 180ms when
 * `mayAnimate` allows as it opens, and when App sets `leaving`, and otherwise
 * appears and goes in place. */
export function Similar(props: {
  source: Item;
  items: Item[];
  loading: boolean;
  /** The last request failed: Similar says so in place, with Retry, rather
   * than as an empty list or a toast (#147 D8). */
  failed: boolean;
  onRetry(): void;
  active: boolean;
  linkActionID: string;
  /** Whether opening now may move (input-modality.ts), asked once as it
   * mounts. */
  mayAnimate(): boolean;
  /** Set when a pointer or a finger closed it: it moves out, then calls
   * `onLeft`. A key's close unmounts it instead. */
  leaving: boolean;
  onLeft(): void;
  /** `inPlace` when a drag has already moved it away. */
  onClose(inPlace?: boolean): void;
  onWalk(item: Item): void;
  onOpen(item: Item): void;
  onExternalOpen(item: Item): void;
  onDiscussion(item: Item): void;
  onSignal(item: Item, value: SignalValue): void;
  onHeart(item: Item): void;
  onCopy(item: Item): void;
  /** A long press on a cell, under touch. */
  onLongPress(item: Item, cell: HTMLElement): void;
}) {
  let body!: HTMLDivElement;
  let overlay!: HTMLElement;
  let scrim!: HTMLDivElement;
  let scrimPressed = false;
  let entrance: Animation[] = [];
  let exit: Animation | undefined;
  const origin = document.activeElement;
  let returned = false;
  // Once, as it starts to leave or as it unmounts, whichever is first: the
  // user may have moved on by the time a moving exit ends.
  const returnFocus = () => {
    if (returned) return;
    returned = true;
    if (origin instanceof HTMLElement && origin.isConnected)
      origin.focus({ preventScroll: true });
  };
  const away = () =>
    window.matchMedia("(prefers-reduced-motion: reduce)").matches
      ? [{ opacity: 1 }, { opacity: 0 }]
      : [
          { transform: getComputedStyle(overlay).transform },
          {
            // A finger drags Similar down at any width, so under touch it
            // moves down too; a phone lays it out as a bottom sheet (#147).
            transform:
              window.matchMedia(phoneViewportQuery).matches ||
              window.matchMedia(coarsePointerQuery).matches
                ? "translateY(100%)"
                : "translateX(100%)",
          },
        ];
  const [focusedID, setFocusedID] = createSignal("");
  const sheetDrag = useSheetDrag({
    panel: () => overlay,
    onDismiss: () => props.onClose(true),
    // The cells scroll; Similar drags only by its grabber and header.
    handle: (target) =>
      target instanceof Element &&
      target.closest(".similar-grabber, .similar-overlay > header") !== null,
  });

  const itemsByID = createMemo(
    () => new Map(props.items.map((item) => [item.item_id, item])),
  );

  // Each source starts at the top, its Cursor on its first Item once its
  // Items arrive. A Signal or Keep that changes an Item, the source included,
  // moves neither, nor focus (#154): these follow the source's ID, not the
  // object a Signal or Keep replaces.
  const sourceID = createMemo(() => props.source.item_id);
  createEffect(
    on(sourceID, () => {
      setFocusedID("");
      if (body) body.scrollTop = 0;
    }),
  );
  createEffect(() => {
    if (!itemsByID().has(focusedID()))
      setFocusedID(props.items[0]?.item_id ?? "");
  });

  // Each source, the first and each walk's, puts focus on Similar itself, as
  // the cell that had it leaves with the old list.
  createEffect(() => {
    sourceID();
    overlay.focus({ preventScroll: true });
  });

  const move = (delta: number) => {
    const next = stepMatch(
      props.items.map((item) => item.item_id),
      focusedID(),
      delta,
    );
    if (next === undefined) return;
    setFocusedID(next);
    focusMatchCell(body, "data-similar-id", next);
  };

  const onKey = (event: KeyboardEvent) => {
    if (
      event.defaultPrevented ||
      event.isComposing ||
      isEditingTarget(event.target)
    )
      return;
    if (!props.active || event.metaKey || event.ctrlKey || event.altKey) return;
    // Close and a cell's own buttons keep Enter; only the cell opens by it.
    if (controlKeepsKey(event)) return;
    const item = props.items.find(
      (candidate) => candidate.item_id === focusedID(),
    );
    if (event.key === "Escape") props.onClose();
    else if (event.key === "ArrowRight" || event.key === "j") move(1);
    else if (event.key === "ArrowLeft" || event.key === "k") move(-1);
    else if (event.key === "ArrowDown") move(2);
    else if (event.key === "ArrowUp") move(-2);
    else if (event.key === "r" && item) props.onWalk(item);
    else if (event.key === "Enter" && item) openMatchByKey(item, props);
    else return;
    event.preventDefault();
  };

  const keepTab = (event: KeyboardEvent) => {
    if (props.active) keepTabInside(overlay, event);
  };

  onMount(() => {
    window.addEventListener("keydown", onKey);
    document.addEventListener("keydown", keepTab, true);
    if (!props.mayAnimate()) return;
    const timing = { duration: PEEK_GROW_MS, easing: PEEK_EASING };
    entrance = [
      overlay.animate(away().reverse(), timing),
      scrim.animate([{ opacity: 0 }, { opacity: 1 }], timing),
    ];
  });
  onCleanup(() => {
    window.removeEventListener("keydown", onKey);
    document.removeEventListener("keydown", keepTab, true);
    // An exit cut short, as by a Similar opened while this one left, never
    // ends the one that replaced it.
    exit?.cancel();
    returnFocus();
  });

  createEffect(() => {
    overlay.inert = props.leaving;
  });

  createEffect(
    on(
      () => props.leaving,
      (leaving) => {
        if (!leaving) return;
        returnFocus();
        // Read where an entrance still running has reached, so the exit
        // leaves from there.
        const frames = away();
        const scrimFrom = getComputedStyle(scrim).opacity;
        for (const animation of entrance) animation.cancel();
        const timing = {
          duration: PEEK_GROW_MS,
          easing: PEEK_EASING,
          fill: "forwards" as const,
        };
        exit = overlay.animate(frames, timing);
        scrim.animate([{ opacity: scrimFrom }, { opacity: 0 }], timing);
        exit.finished.then(props.onLeft, () => undefined);
      },
      { defer: true },
    ),
  );

  return (
    <div
      class="similar-layer"
      data-leaving={props.leaving ? "" : undefined}
      role="presentation"
      onPointerDown={(event) => {
        scrimPressed = event.target === event.currentTarget;
      }}
      // Closing on the press would hand the rest of the click to what lies
      // under the scrim, taking focus from where Similar returns it, as the
      // header's sheets close (HeaderSheet).
      on:click={(event) => {
        if (scrimPressed && event.target === event.currentTarget)
          props.onClose();
        scrimPressed = false;
      }}
    >
      <div
        ref={scrim}
        class="sheet-scrim-visual"
        aria-hidden="true"
        style={{ opacity: sheetDrag.scrimOpacity() }}
      />
      <aside
        ref={overlay}
        class="similar-overlay"
        classList={{ "sheet-dragging": sheetDrag.dragging() }}
        style={{ transform: `translateY(${sheetDrag.offset()}px)` }}
        role="dialog"
        aria-modal="true"
        tabindex="-1"
        aria-label={`Similar to ${props.source.title}`}
        onPointerDown={sheetDrag.onPointerDown}
        onPointerMove={sheetDrag.onPointerMove}
        onPointerUp={sheetDrag.onPointerUp}
        onPointerCancel={sheetDrag.onPointerCancel}
      >
        <i class="similar-grabber" aria-hidden="true" />
        <header>
          <div>
            <small>Similar</small>
            <h2>{props.source.title}</h2>
          </div>
          <button
            type="button"
            aria-label="Close Similar"
            onClick={() => props.onClose()}
          >
            <Icon name="close" />
          </button>
        </header>
        <p class="sr-only" role="status" aria-live="polite">
          {similarAnnouncement({
            loading: props.loading,
            failed: props.failed,
            count: props.items.length,
          })}
        </p>
        <div class="similar-body" ref={body}>
          <Show
            when={!props.loading}
            fallback={
              <div class="similar-placeholders">
                <i />
                <i />
                <i />
                <i />
              </div>
            }
          >
            <Show
              when={!props.failed}
              fallback={
                <div class="similar-failure">
                  <h3>{SIMILAR_FAILED}</h3>
                  <button
                    type="button"
                    class="grid-state-primary"
                    onClick={() => {
                      // Focus stays in Similar as the button goes.
                      overlay.focus({ preventScroll: true });
                      props.onRetry();
                    }}
                  >
                    Retry
                  </button>
                </div>
              }
            >
              <Show
                when={props.items.length > 0}
                fallback={
                  <div class="similar-empty">
                    <h3>Nothing close yet.</h3>
                    <p>
                      Sema needs a few more Items on this topic before it can
                      find Similar Items.
                    </p>
                  </div>
                }
              >
                <div class="similar-grid">
                  {/* Keyed by Item ID, not by object: a Signal or Keep maps
                      its Item to a new object, and a cell that remounted
                      would take the focused control with it (#154). */}
                  <For each={props.items.map((item) => item.item_id)}>
                    {(id) => {
                      const item = lastKnown(() => itemsByID().get(id));
                      return (
                        <MatchCell
                          surface="similar"
                          item={item()}
                          archive={false}
                          reason={true}
                          query={undefined}
                          focused={id === focusedID()}
                          linkActionActive={props.linkActionID === id}
                          onFocus={() => setFocusedID(id)}
                          onOpen={() => props.onOpen(item())}
                          onExternalOpen={() => props.onExternalOpen(item())}
                          onDiscussion={() => props.onDiscussion(item())}
                          onSignal={(value) => props.onSignal(item(), value)}
                          onHeart={() => props.onHeart(item())}
                          onCopy={() => props.onCopy(item())}
                          onSimilar={() => props.onWalk(item())}
                          onLongPress={(cell) =>
                            props.onLongPress(item(), cell)
                          }
                        />
                      );
                    }}
                  </For>
                </div>
              </Show>
            </Show>
          </Show>
        </div>
      </aside>
    </div>
  );
}
