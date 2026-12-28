import {
  createEffect,
  createMemo,
  For,
  Match,
  on,
  onCleanup,
  onMount,
  Switch,
  untrack,
} from "solid-js";
import {
  SEARCH_FAILED,
  type SearchSection,
  searchAnnouncement,
  searchEmptyHint,
  searchEmptyLabel,
  visibleSearchSections,
} from "../search";
import type { SignalValue } from "../signal-feedback";
import type { Item, SearchResponse } from "../types";
import { controlKeepsKey, isEditingTarget } from "./keyboard";
import { lastKnown } from "./last-known";
import { MatchCell } from "./MatchCell";
import { focusMatchCell, openMatchByKey, stepMatch } from "./match-keys";

interface SearchResultsProps {
  query: string;
  scopeLabel?: string;
  response?: SearchResponse;
  loading: boolean;
  /** The last request failed: Search says so in place, with Retry, rather
   * than as an empty answer or a toast (#147 D8). */
  failed: boolean;
  onRetry(): void;
  focusedID: string;
  /** A change moves focus to the focused result without scrolling, as the
   * reader opened from it closes (#148). */
  focusKey: number;
  active: boolean;
  linkActionID: string;
  onFocus(id: string): void;
  onOpen(item: Item, archive: boolean): void;
  onExternalOpen(item: Item): void;
  onDiscussion(item: Item): void;
  onSignal(item: Item, value: SignalValue): void;
  onHeart(item: Item): void;
  onCopy(item: Item): void;
  onSimilar(item: Item): void;
  /** A long press on a result, under touch (#151). */
  onLongPress(item: Item, archive: boolean, cell: HTMLElement): void;
  onEscape(): void;
}

export function SearchResults(props: SearchResultsProps) {
  let scroller!: HTMLDivElement;
  const sections = createMemo<SearchSection[]>(() =>
    visibleSearchSections(props.response),
  );
  const sectionsByKey = createMemo(
    () => new Map(sections().map((section) => [section.key, section])),
  );
  const linear = createMemo(() =>
    sections().flatMap((section) =>
      section.items.map((item) => ({ item, archive: section.archive })),
    ),
  );

  // From the input, ArrowDown steps into the results at the first (#148).
  const move = (delta: number, fromInput = false) => {
    const ids = linear().map(({ item }) => item.item_id);
    const next = fromInput ? ids[0] : stepMatch(ids, props.focusedID, delta);
    if (next === undefined) return;
    props.onFocus(next);
    focusMatchCell(scroller, "data-search-id", next);
  };

  const onKey = (event: KeyboardEvent) => {
    if (event.defaultPrevented || event.isComposing) return;
    if (!props.active || event.metaKey || event.ctrlKey || event.altKey) return;
    // Retry and a cell's own buttons keep Enter; only the cell opens by it.
    if (controlKeepsKey(event)) return;
    const targetIsInput = isEditingTarget(event.target);
    const current = () =>
      linear().find(({ item }) => item.item_id === props.focusedID);
    if (event.key === "Escape") {
      props.onEscape();
    } else if (
      event.key === "ArrowDown" ||
      (!targetIsInput && event.key === "j")
    ) {
      move(1, targetIsInput);
    } else if (
      !targetIsInput &&
      (event.key === "ArrowUp" || event.key === "k")
    ) {
      move(-1);
    } else if (
      !targetIsInput &&
      (event.key === "ArrowRight" || event.key === "ArrowLeft")
    ) {
      move(event.key === "ArrowRight" ? 1 : -1);
    } else if (!targetIsInput && event.key === "Enter") {
      const found = current();
      if (found)
        openMatchByKey(found.item, {
          onExternalOpen: props.onExternalOpen,
          onOpen: (item) => props.onOpen(item, found.archive),
        });
    } else if (!targetIsInput && event.key === "r") {
      const found = current();
      if (found) props.onSimilar(found.item);
    } else {
      return;
    }
    event.preventDefault();
  };

  createEffect(
    on(
      () => props.focusKey,
      () => {
        const id = untrack(() => props.focusedID);
        requestAnimationFrame(() => {
          // A result that takes focus is the focused one, so one a key has
          // moved on from is passed over (#243).
          if (props.focusedID !== id) return;
          scroller
            .querySelector<HTMLElement>(`[data-search-id="${CSS.escape(id)}"]`)
            ?.focus({ preventScroll: true });
        });
      },
      { defer: true },
    ),
  );

  onMount(() => window.addEventListener("keydown", onKey));
  onCleanup(() => window.removeEventListener("keydown", onKey));

  // The first load has nothing to show yet; a newer query keeps the old
  // answer, dimmed, until its own arrives (#147 D13).
  const firstLoad = () => props.loading && !props.response;

  return (
    <section class="search-results" ref={scroller} aria-label="Search results">
      <p class="sr-only" role="status" aria-live="polite">
        {searchAnnouncement({
          loading: props.loading,
          failed: props.failed,
          response: props.response,
        })}
      </p>
      <div
        class="search-answer"
        classList={{ "search-stale": props.loading && !firstLoad() }}
        aria-busy={props.loading || undefined}
      >
        <Switch
          fallback={
            <For each={sections().map((section) => section.key)}>
              {(key) => {
                // Keyed by key and Item ID, not by object: a Signal or Keep
                // maps its Item to a new object, and a cell that remounted
                // would take the focused control with it (#154).
                const section = lastKnown(() => sectionsByKey().get(key));
                const itemsByID = createMemo(
                  () =>
                    new Map(
                      section().items.map((item) => [item.item_id, item]),
                    ),
                );
                return (
                  <section class="search-section" data-section={key}>
                    <header>
                      <span>{section().heading}</span>
                      <i />
                      <small>{section().items.length}</small>
                    </header>
                    <div class="search-cell-grid">
                      <For each={section().items.map((item) => item.item_id)}>
                        {(id) => {
                          const item = lastKnown(() => itemsByID().get(id));
                          const archive = () => section().archive;
                          return (
                            <MatchCell
                              surface="result"
                              item={item()}
                              archive={archive()}
                              reason={section().near}
                              query={section().near ? undefined : props.query}
                              focused={id === props.focusedID}
                              linkActionActive={id === props.linkActionID}
                              onFocus={() => props.onFocus(id)}
                              onOpen={() => props.onOpen(item(), archive())}
                              onExternalOpen={() =>
                                props.onExternalOpen(item())
                              }
                              onDiscussion={() => props.onDiscussion(item())}
                              onSignal={(value) =>
                                props.onSignal(item(), value)
                              }
                              onHeart={() => props.onHeart(item())}
                              onCopy={() => props.onCopy(item())}
                              onSimilar={() => props.onSimilar(item())}
                              onLongPress={(cell) =>
                                props.onLongPress(item(), archive(), cell)
                              }
                            />
                          );
                        }}
                      </For>
                    </div>
                  </section>
                );
              }}
            </For>
          }
        >
          <Match when={props.failed}>
            <section class="search-failure">
              <h2>{SEARCH_FAILED}</h2>
              <button
                type="button"
                class="grid-state-primary"
                onClick={() => props.onRetry()}
              >
                Retry
              </button>
            </section>
          </Match>
          <Match when={firstLoad()}>
            <For each={["Matches", "Near matches"]}>
              {(heading) => (
                <section class="search-section search-placeholder">
                  <header>
                    <span>{heading}</span>
                    <i />
                    <small />
                  </header>
                  <div class="search-cell-grid" aria-hidden="true">
                    <i />
                    <i />
                  </div>
                </section>
              )}
            </For>
          </Match>
          <Match when={sections().length === 0}>
            <SearchEmpty
              query={props.query}
              scopeLabel={props.scopeLabel}
              semantic={props.response?.semantic_available !== false}
            />
          </Match>
        </Switch>
      </div>
    </section>
  );
}

function SearchEmpty(props: {
  query: string;
  scopeLabel?: string;
  semantic: boolean;
}) {
  return (
    <section class="search-empty">
      <h2>{searchEmptyLabel(props.query, props.scopeLabel)}</h2>
      <p>{searchEmptyHint(props.semantic)}</p>
    </section>
  );
}
