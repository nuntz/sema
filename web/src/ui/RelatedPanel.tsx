import {
  createEffect,
  createSignal,
  For,
  onCleanup,
  onMount,
  Show,
} from "solid-js";
import { Icon } from "../components/Icon";
import { redditPrimaryRoute } from "../reddit-item";
import type { Item } from "../types";
import { phoneViewportQuery } from "../viewport";
import { isEditingTarget } from "./keyboard";
import { MatchCell } from "./MatchCell";
import { useSheetDrag } from "./use-sheet-drag";

export function RelatedPanel(props: {
  source: Item;
  items: Item[];
  loading: boolean;
  active: boolean;
  linkActionID: string;
  onClose(): void;
  onWalk(item: Item): void;
  onOpen(item: Item): void;
  onExternalOpen(item: Item): void;
  onDiscussion(item: Item): void;
  onSignal(item: Item, value: -1 | 0 | 1): void;
  onHeart(item: Item): void;
  onCopy(item: Item): void;
}) {
  let body!: HTMLDivElement;
  let panel!: HTMLElement;
  const [focusedID, setFocusedID] = createSignal("");
  const sheetDrag = useSheetDrag({
    panel: () => panel,
    enabled: () => window.matchMedia(phoneViewportQuery).matches,
    scrollTop: (target) =>
      target instanceof Node && body?.contains(target) ? body.scrollTop : 0,
    onDismiss: props.onClose,
  });

  createEffect(() => {
    props.source.item_id;
    setFocusedID(props.items[0]?.item_id ?? "");
    if (body) body.scrollTop = 0;
  });

  const move = (delta: number) => {
    if (props.items.length === 0) return;
    const current = Math.max(
      0,
      props.items.findIndex((item) => item.item_id === focusedID()),
    );
    const next =
      props.items[
        Math.max(0, Math.min(props.items.length - 1, current + delta))
      ];
    setFocusedID(next.item_id);
    requestAnimationFrame(() =>
      body
        .querySelector<HTMLElement>(
          `[data-related-id="${CSS.escape(next.item_id)}"]`,
        )
        ?.focus({ preventScroll: true }),
    );
  };

  const onKey = (event: KeyboardEvent) => {
    if (
      event.defaultPrevented ||
      event.isComposing ||
      isEditingTarget(event.target)
    )
      return;
    if (!props.active || event.metaKey || event.ctrlKey || event.altKey) return;
    const item = props.items.find(
      (candidate) => candidate.item_id === focusedID(),
    );
    if (event.key === "Escape") props.onClose();
    else if (event.key === "ArrowRight" || event.key === "j") move(1);
    else if (event.key === "ArrowLeft" || event.key === "k") move(-1);
    else if (event.key === "ArrowDown") move(2);
    else if (event.key === "ArrowUp") move(-2);
    else if (event.key === "r" && item) props.onWalk(item);
    else if (event.key === "Enter" && item) {
      const route = redditPrimaryRoute(item);
      if (route.kind === "external") {
        props.onExternalOpen(item);
        window.open(route.url, "_blank", "noopener,noreferrer");
      } else props.onOpen(item);
    } else return;
    event.preventDefault();
  };

  onMount(() => window.addEventListener("keydown", onKey));
  onCleanup(() => window.removeEventListener("keydown", onKey));

  return (
    <div
      class="related-layer"
      role="presentation"
      onPointerDown={(event) =>
        event.target === event.currentTarget && props.onClose()
      }
    >
      <div
        class="sheet-scrim-visual"
        aria-hidden="true"
        style={{ opacity: sheetDrag.scrimOpacity() }}
      />
      <aside
        ref={panel}
        class="related-panel"
        classList={{ "sheet-dragging": sheetDrag.dragging() }}
        style={{ transform: `translateY(${sheetDrag.offset()}px)` }}
        role="dialog"
        aria-modal="true"
        aria-label={`Similar to ${props.source.title}`}
        onPointerDown={sheetDrag.onPointerDown}
        onPointerMove={sheetDrag.onPointerMove}
        onPointerUp={sheetDrag.onPointerUp}
        onPointerCancel={sheetDrag.onPointerCancel}
      >
        <i class="related-grabber" aria-hidden="true" />
        <header>
          <div>
            <small>SIMILAR</small>
            <h2>{props.source.title}</h2>
          </div>
          <button
            type="button"
            aria-label="Close related items"
            onClick={props.onClose}
          >
            <Icon name="close" />
          </button>
        </header>
        <div class="related-body" ref={body}>
          <Show
            when={!props.loading}
            fallback={
              <div class="related-placeholders">
                <i />
                <i />
                <i />
                <i />
              </div>
            }
          >
            <Show
              when={props.items.length > 0}
              fallback={
                <div class="related-empty">
                  <h3>Nothing close yet.</h3>
                  <p>
                    Sema needs a few more items in this topic before it can find
                    neighbours.
                  </p>
                </div>
              }
            >
              <div class="related-grid">
                <For each={props.items}>
                  {(item) => (
                    <MatchCell
                      surface="similar"
                      item={item}
                      reason={true}
                      sizes={`${phoneViewportQuery} calc((100vw - 36px) / 2), 192px`}
                      focused={item.item_id === focusedID()}
                      linkActionActive={props.linkActionID === item.item_id}
                      onFocus={() => setFocusedID(item.item_id)}
                      onOpen={() => props.onOpen(item)}
                      onExternalOpen={() => props.onExternalOpen(item)}
                      onDiscussion={() => props.onDiscussion(item)}
                      onSignal={(value) => props.onSignal(item, value)}
                      onHeart={() => props.onHeart(item)}
                      onCopy={() => props.onCopy(item)}
                    />
                  )}
                </For>
              </div>
            </Show>
          </Show>
        </div>
      </aside>
    </div>
  );
}
