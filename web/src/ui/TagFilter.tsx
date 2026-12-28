import {
  createEffect,
  createMemo,
  createSignal,
  For,
  onCleanup,
  onMount,
  Show,
} from "solid-js";
import { Icon } from "../components/Icon";
import { Tooltip } from "../components/Tooltip";
import { formatCount } from "../count-label";
import { sameGridScope } from "../grid-scope";
import type { Feed, FeedItemCounts, GridScope } from "../types";
import { mouseMoved } from "./mouse-moved";
import { SourceBadge } from "./SourceBadge";
import {
  feedScopeChip,
  optionScope,
  type ScopeFilterOption,
  scopeFilterOptions,
  scopeForClosedEscape,
  scopeForEnter,
  scopeOptionCountTitle,
  scopeOptionID,
  scopeOptionIndex,
  scopeToLabel,
} from "./tag-options";

export type TagFilterMode = "all" | "feeds";
export interface TagFilterOpenRequest {
  id: number;
  mode: TagFilterMode;
}

export function TagFilter(props: {
  feeds: Feed[];
  itemCounts: FeedItemCounts;
  unreadOnly: boolean;
  value: GridScope;
  /** Items in the current Scope, once known; named on the chip that changes it. */
  scopeCount?: number;
  active: boolean;
  openRequest?: TagFilterOpenRequest;
  /** Whether the chip's body and × carry Tooltips; below 860px they don't. */
  chipTooltips: boolean;
  /** The tag strip is on screen and owns the way in; show no trigger. */
  hideTrigger?: boolean;
  tooltipDisabled?: boolean;
  onOpenChange?(open: boolean): void;
  onChange(scope: GridScope): void;
}) {
  const [open, setOpen] = createSignal(false);
  const [query, setQuery] = createSignal("");
  const [highlight, setHighlight] = createSignal(0);
  const [mode, setMode] = createSignal<TagFilterMode>("all");
  let input!: HTMLInputElement;
  let list!: HTMLDivElement;
  let previousOpenRequest = props.openRequest?.id;

  const matches = createMemo(() => {
    const options = scopeFilterOptions(
      props.feeds,
      query(),
      props.itemCounts,
      props.unreadOnly,
    );
    return mode() === "feeds"
      ? options.filter((option) => option.kind === "feed")
      : options;
  });
  const tagMatches = createMemo(() =>
    matches().filter(
      (option): option is Extract<ScopeFilterOption, { kind: "tag" }> =>
        option.kind === "tag",
    ),
  );
  const feedMatches = createMemo(() =>
    matches().filter(
      (option): option is Extract<ScopeFilterOption, { kind: "feed" }> =>
        option.kind === "feed",
    ),
  );
  // Before anything is typed, an empty list says why it is empty (#197).
  const emptyCopy = () => {
    if (query()) return "no matching scope";
    if (props.feeds.length === 0) return "No Feeds yet";
    if (props.feeds.every((feed) => feed.muted)) return "All Feeds muted";
    return "no matching scope";
  };
  const activeFeed = createMemo(() => feedScopeChip(props.value, props.feeds));
  // The current Scope's option is the selected one, marked with a check;
  // the highlight is the active descendant, which the arrow keys move.
  const current = (option: ScopeFilterOption) =>
    sameGridScope(option, props.value);

  // Every scroll here moves the list alone, so the page behind it stays put.
  const highlightedRow = () => {
    const option = matches()[highlight()];
    return option && document.getElementById(scopeOptionID(option));
  };
  const centreHighlight = () => {
    const row = highlightedRow();
    if (row)
      list.scrollTop =
        row.offsetTop - (list.clientHeight - row.offsetHeight) / 2;
  };
  /** Moves the highlight by key to `index`, round either end, scrolling only
   * as far as shows its row; the first row shows the heading above it too. */
  const moveHighlight = (index: number) => {
    const count = Math.max(matches().length, 1);
    setHighlight((index + count) % count);
    const row = highlightedRow();
    if (!row) return;
    const top = highlight() === 0 ? 0 : row.offsetTop;
    const bottom = row.offsetTop + row.offsetHeight;
    if (top < list.scrollTop) list.scrollTop = top;
    else if (bottom > list.scrollTop + list.clientHeight)
      list.scrollTop = bottom - list.clientHeight;
  };

  const begin = (nextMode: TagFilterMode = "all") => {
    setMode(nextMode);
    setQuery("");
    // It opens on the current Scope, so Enter keeps it (#193), with its row in
    // the middle of the list, between the Scopes on either side.
    setHighlight(scopeOptionIndex(matches(), props.value));
    setOpen(true);
    // The Tag strip opens it from an effect, which draws the rows only once it
    // ends.
    queueMicrotask(() => {
      input?.focus();
      centreHighlight();
    });
  };
  const apply = (scope: GridScope) => {
    props.onChange(scope);
    setOpen(false);
    setQuery("");
  };
  const clear = () => apply(null);

  createEffect(() => props.onOpenChange?.(open()));
  createEffect(() => {
    const request = props.openRequest;
    if (request && request.id !== previousOpenRequest) begin(request.mode);
    previousOpenRequest = request?.id;
  });

  onMount(() => {
    const keydown = (event: KeyboardEvent) => {
      if (
        event.defaultPrevented ||
        event.isComposing ||
        !props.active ||
        event.repeat ||
        event.metaKey ||
        event.ctrlKey ||
        event.altKey
      )
        return;
      const target = event.target;
      if (
        target instanceof HTMLElement &&
        (target.isContentEditable || target.matches("input, textarea, select"))
      )
        return;
      if (event.key === "#") {
        event.preventDefault();
        begin("all");
      } else if (event.key === "Escape" && !open()) {
        const next = scopeForClosedEscape(props.value);
        if (next !== undefined) {
          event.preventDefault();
          apply(next);
        }
      }
    };
    window.addEventListener("keydown", keydown);
    onCleanup(() => window.removeEventListener("keydown", keydown));
  });

  const onKeyDown = (event: KeyboardEvent) => {
    const available = matches();
    if (event.key === "ArrowDown") {
      event.preventDefault();
      moveHighlight(highlight() + 1);
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      moveHighlight(highlight() - 1);
    } else if (event.key === "Enter") {
      event.preventDefault();
      const next = scopeForEnter(available, highlight());
      if (next) apply(next);
    } else if (event.key === "Tab") {
      const option = available[highlight()] ?? available[0];
      if (option) {
        event.preventDefault();
        setQuery(option.label);
      }
    } else if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      setOpen(false);
      setQuery("");
      input?.blur();
    } else if (event.key === "Backspace" && !query()) {
      clear();
    }
  };

  return (
    <div class="grid-tag-filter" classList={{ "is-open": open() }}>
      <Show
        when={open()}
        fallback={
          <Show
            when={props.value}
            fallback={
              <Show when={!props.hideTrigger}>
                <Tooltip
                  name="Scope to a tag or feed"
                  shortcut="#"
                  disabled={props.tooltipDisabled}
                >
                  <button
                    type="button"
                    class="chrome-icon header-icon-button tag-trigger"
                    aria-label="Scope to a tag or feed"
                    onClick={() => begin("all")}
                  >
                    <Icon name="hash" size={18} />
                  </button>
                </Tooltip>
              </Show>
            }
          >
            {(scope) => {
              const isFeed = () => scope().kind === "feed";
              const title = () => activeFeed()?.title ?? scope().value;
              const bodyName = () =>
                scopeToLabel(
                  isFeed() ? title() : `#${scope().value}`,
                  props.scopeCount,
                );
              const body = () => (
                <button
                  type="button"
                  class="tag-chip-body"
                  aria-label={bodyName()}
                  onClick={() => begin(isFeed() ? "feeds" : "all")}
                >
                  <Show
                    when={isFeed()}
                    fallback={<span class="tag-chip-hash">#</span>}
                  >
                    <SourceBadge
                      connector={activeFeed()?.option?.connector}
                      imageURL={activeFeed()?.option?.faviconURL}
                      title={title()}
                      size={16}
                    />
                  </Show>
                  {/* Keyed so a changed name gets a new element: Chromium
                      keeps the direction `dir="auto"` chose for the old text,
                      such as the Feed ID shown until the Feed list arrives. */}
                  <Show when={isFeed() ? title() : scope().value} keyed>
                    {(name) => (
                      <span class="tag-chip-name" dir="auto">
                        {name}
                      </span>
                    )}
                  </Show>
                </button>
              );
              const close = () => (
                <button
                  type="button"
                  class="tag-chip-close"
                  aria-label="Show all feeds"
                  onClick={clear}
                >
                  <Icon name="close" size={13} />
                </button>
              );
              return (
                <div class="active-tag-chip">
                  <Show
                    when={props.chipTooltips}
                    fallback={
                      <>
                        {body()}
                        {close()}
                      </>
                    }
                  >
                    <Tooltip
                      name={bodyName()}
                      shortcut="#"
                      disabled={props.tooltipDisabled}
                    >
                      {body()}
                    </Tooltip>
                    <Tooltip
                      name="Show all feeds"
                      shortcut="Esc"
                      disabled={props.tooltipDisabled}
                    >
                      {close()}
                    </Tooltip>
                  </Show>
                </div>
              );
            }}
          </Show>
        }
      >
        <div class="tag-combobox">
          <span>
            {mode() === "feeds" ? <Icon name="newspaper" size={14} /> : "#"}
          </span>
          <input
            ref={input}
            aria-label={
              mode() === "feeds" ? "Scope to a feed" : "Scope to a tag or feed"
            }
            role="combobox"
            aria-expanded="true"
            aria-controls="grid-scope-options"
            aria-activedescendant={
              matches()[highlight()]
                ? scopeOptionID(matches()[highlight()])
                : undefined
            }
            value={query()}
            onInput={(event) => {
              setQuery(event.currentTarget.value);
              setHighlight(0);
              list.scrollTop = 0;
            }}
            onKeyDown={onKeyDown}
            onBlur={(event) => {
              if (
                !event.currentTarget.parentElement?.parentElement?.contains(
                  event.relatedTarget as Node,
                )
              )
                setOpen(false);
            }}
          />
          <div
            ref={list}
            id="grid-scope-options"
            class="grid-tag-menu"
            role="listbox"
          >
            <Show
              when={matches().length > 0}
              fallback={<span class="no-tag">{emptyCopy()}</span>}
            >
              <Show when={tagMatches().length > 0}>
                <span class="grid-scope-heading">Tags</span>
                <For each={tagMatches()}>
                  {(option) => {
                    const index = () => matches().indexOf(option);
                    return (
                      <button
                        id={scopeOptionID(option)}
                        type="button"
                        role="option"
                        aria-selected={current(option)}
                        class="tag-scope-option"
                        classList={{ highlighted: index() === highlight() }}
                        onMouseDown={(event) => event.preventDefault()}
                        onMouseMove={(event) => {
                          if (mouseMoved(event)) setHighlight(index());
                        }}
                        onClick={() => apply(optionScope(option))}
                      >
                        <span>{option.tag}</span>
                        <Show when={current(option)}>
                          <Icon name="check" size={13} />
                        </Show>
                        <small
                          title={scopeOptionCountTitle(
                            option.count,
                            props.unreadOnly,
                          )}
                        >
                          {formatCount(option.count)}
                        </small>
                      </button>
                    );
                  }}
                </For>
              </Show>
              <Show when={feedMatches().length > 0}>
                <span class="grid-scope-heading feed-scope-heading">Feeds</span>
                <For each={feedMatches()}>
                  {(option) => {
                    const index = () => matches().indexOf(option);
                    return (
                      <button
                        id={scopeOptionID(option)}
                        type="button"
                        role="option"
                        aria-selected={current(option)}
                        class="feed-scope-option"
                        classList={{ highlighted: index() === highlight() }}
                        onMouseDown={(event) => event.preventDefault()}
                        onMouseMove={(event) => {
                          if (mouseMoved(event)) setHighlight(index());
                        }}
                        onClick={() => apply(optionScope(option))}
                      >
                        <SourceBadge
                          connector={option.connector}
                          imageURL={option.faviconURL}
                          title={option.title}
                          size={16}
                        />
                        <span dir="auto">{option.title}</span>
                        <Show when={current(option)}>
                          <Icon name="check" size={13} />
                        </Show>
                        <small
                          title={scopeOptionCountTitle(
                            option.count,
                            props.unreadOnly,
                          )}
                        >
                          {formatCount(option.count)}
                        </small>
                      </button>
                    );
                  }}
                </For>
              </Show>
            </Show>
          </div>
        </div>
      </Show>
    </div>
  );
}
