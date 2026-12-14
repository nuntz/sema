import {
  createEffect,
  createMemo,
  createResource,
  createSignal,
  createUniqueId,
  For,
  on,
  onCleanup,
  onMount,
  Show,
} from "solid-js";
import type { AppAPI } from "../api/client";
import { archiveSize } from "../archive";
import { clockNow, relativeTimeAgo } from "../clock";
import { AppMark } from "../components/AppMark";
import { Icon } from "../components/Icon";
import {
  brokenSince,
  cadenceLabel,
  cadencePin,
  compareFeeds,
  type FeedFilter,
  type FeedSort,
  feedCount,
  feedFilterCounts,
  filterFeeds,
} from "../feed-manager";
import { createMediaQuery } from "../media-query";
import type { Feed, FeedCandidate, FeedItemCounts } from "../types";
import { phoneViewportQuery } from "../viewport";
import { DestinationSettings } from "./DestinationSettings";
import {
  addFeedErrorMessage,
  type DiscoveryState,
  discoveredCandidateState,
  discoveryFailureMessage,
} from "./feed-discovery";
import {
  extractionShare,
  extractionText,
  feedErrorDetails,
  feedLeanText,
  feedRowFacts,
  feedStatusBlock,
  rankingCountsText,
  tagRefusal,
} from "./feed-facts";
import { domainName, drawerDescriptor, upsertFeed } from "./feed-list";
import { createFeedsOverlay } from "./feeds-overlay";
import {
  type OPMLImportOutcome,
  OPMLImportReport,
  opmlImportError,
} from "./OPMLImportReport";
import { type BadgeSize, SourceBadge } from "./SourceBadge";
import { keepTabInside } from "./sheet-focus";
import { displayFeedTitle as displayTitle } from "./tag-options";

/** The Feeds the last removals took while their Undo lasts: one Feed's
 * removal or a bulk removal, which `undo` restores together. */
export type FeedRemovalUndo = { count: number; undo(): void };

/** The Feed removal Undo, which App shows in the bottom notice stack's Undo
 * slot, so it clears the home indicator (#161). */
export function FeedUndoToast(props: { offer: FeedRemovalUndo }) {
  return (
    <div class="feed-undo">
      <span>{feedRemovedText(props.offer.count)}</span>
      <button type="button" onClick={() => props.offer.undo()}>
        Undo
      </button>
    </div>
  );
}

export const feedRemovedText = (count: number) =>
  count === 1 ? "Feed removed" : `${count} feeds removed`;

export function Feeds(props: {
  api: AppAPI;
  itemCounts: FeedItemCounts | undefined;
  onRefreshCounts(): Promise<void>;
  focusSearch?: boolean;
  /** A change moves focus to the view itself, as when the Dock beside it
   * goes and takes focus with it (#221). */
  focusKey: number;
  heartCount: number;
  onBack(): void;
  onKeys(): void;
  characterShortcuts?: boolean;
  onCharacterShortcuts?(enabled: boolean): void;
  onSignOut(): void;
  onFeedsChanged?(): void;
  onSendLabel?(label: string | null): void;
  onToast(kind: "success" | "error", message: string): void;
  /** Whether the drawer and Add feed may move as they open and close (#157). */
  mayAnimate(): boolean;
  /** Called with the removal Undo on offer, or undefined once it ends. */
  onRemovalUndo(offer: FeedRemovalUndo | undefined): void;
}) {
  const [feeds, { refetch, mutate: setFeeds }] = createResource(() =>
    props.api.feeds(),
  );
  const phone = createMediaQuery(phoneViewportQuery);
  const [account, { refetch: refetchAccount, mutate: setAccount }] =
    createResource(() => props.api.me());
  const [filter, setFilter] = createSignal<FeedFilter>("all");
  const counts = createMemo(() =>
    feedFilterCounts(feeds() ?? [], props.itemCounts),
  );
  const toggleFilter = (next: FeedFilter) =>
    setFilter(filter() === next ? "all" : next);
  const [query, setQuery] = createSignal("");
  const [sort, setSort] = createSignal<FeedSort>("title");
  const [selectedID, setSelectedID] = createSignal("");
  const [adding, setAdding] = createSignal(false);
  const [importOutcome, setImportOutcome] = createSignal<OPMLImportOutcome>();
  const [busy, setBusy] = createSignal(false);
  const [recomputing, setRecomputing] = createSignal(false);
  const [undoFeeds, setUndoFeeds] = createSignal<Feed[]>([]);
  const [triageBusy, setTriageBusy] = createSignal(false);
  const [confirmRemoval, setConfirmRemoval] = createSignal<Feed[]>([]);
  const longBroken = createMemo(() => {
    const now = Date.now();
    return (feeds() ?? []).filter((feed) => {
      const since = brokenSince(feed, now);
      return since !== undefined && now - Date.parse(since) >= 7 * 86400000;
    });
  });
  let undoTimer: number | undefined;
  let input!: HTMLInputElement;
  let searchInput!: HTMLInputElement;
  let addButton!: HTMLButtonElement;
  let list!: HTMLDivElement;
  /** Where focus goes once the drawer of a removed Feed closes: the row
   * after it, or before it when it was last. */
  let focusAfterRemoval: { removed: string; next?: string } | undefined;

  onMount(() => {
    if (props.itemCounts === undefined) void props.onRefreshCounts();
    if (props.focusSearch) searchInput.focus();
  });
  // The view takes focus only when asked, so a click on its blank space
  // still leaves focus on the page, as a Safari opener needs (#156).
  let view!: HTMLElement;
  createEffect(
    on(
      () => props.focusKey,
      () => {
        view.tabIndex = -1;
        view.addEventListener("blur", () => view.removeAttribute("tabindex"), {
          once: true,
        });
        view.focus({ preventScroll: true });
      },
      { defer: true },
    ),
  );

  // The drawer lives as long as its Feed is selected, so a refetch updates it
  // in place (#157); a Feed just removed keeps its drawer while it closes.
  const selected = createMemo<Feed | undefined>((previous) => {
    const id = selectedID();
    if (!id) return undefined;
    return (
      feeds()?.find((feed) => feed.feed_id === id) ??
      (previous?.feed_id === id ? previous : undefined)
    );
  });
  const feedsByID = createMemo(
    () => new Map((feeds() ?? []).map((feed) => [feed.feed_id, feed])),
  );
  const allTags = createMemo(() =>
    [...new Set((feeds() ?? []).flatMap((feed) => feed.tags ?? []))].sort(),
  );
  const attention = createMemo(
    () =>
      feeds()?.filter(
        (feed) => feed.status === "broken" || feed.status === "slowed",
      ).length ?? 0,
  );
  const visibleFeeds = createMemo(() =>
    filterFeeds(feeds() ?? [], filter(), query(), props.itemCounts).sort(
      compareFeeds(sort(), props.itemCounts),
    ),
  );
  // Rows are keyed on the Feed's ID, so a refetch keeps each row, and the
  // focus on it, in place.
  const visibleIDs = createMemo(() =>
    visibleFeeds().map((feed) => feed.feed_id),
  );
  const rowFor = (id: string | undefined) =>
    id === undefined
      ? undefined
      : [...list.querySelectorAll<HTMLElement>(".feed-manage-row")].find(
          (row) => row.dataset.feedId === id,
        );
  const drawerReturn = (id: string) => {
    const removal =
      focusAfterRemoval?.removed === id ? focusAfterRemoval : undefined;
    // Once used: Undo restores a Feed with the same ID, whose drawer then
    // returns focus to its own row (#156).
    focusAfterRemoval = undefined;
    return rowFor(removal ? removal.next : id) ?? searchInput;
  };

  const refresh = async () => {
    await refetch();
    props.onFeedsChanged?.();
  };

  const importFile = async (file?: File) => {
    if (!file) return;
    setBusy(true);
    setImportOutcome(undefined);
    try {
      const result = await props.api.importOPML(file);
      setImportOutcome({ result });
      await refresh();
    } catch (error) {
      setImportOutcome({ error: opmlImportError(error) });
    } finally {
      setBusy(false);
      input.value = "";
    }
  };

  const exportOPML = async () => {
    setBusy(true);
    try {
      const blob = await props.api.exportOPML();
      const href = URL.createObjectURL(blob);
      const anchor = document.createElement("a");
      anchor.href = href;
      anchor.download = "sema-feeds.opml";
      anchor.click();
      URL.revokeObjectURL(href);
      props.onToast("success", "OPML exported");
    } catch {
      props.onToast("error", "Couldn’t export OPML");
    } finally {
      setBusy(false);
    }
  };

  const offerUndo = (removed: Feed[]) => {
    if (!removed.length) return;
    setUndoFeeds((current) => [...current, ...removed]);
    window.clearTimeout(undoTimer);
    undoTimer = window.setTimeout(() => setUndoFeeds([]), 8_000);
  };

  const remove = async (feed: Feed) => {
    const ids = visibleIDs();
    const at = ids.indexOf(feed.feed_id);
    await props.api.deleteFeed(feed.feed_id);
    focusAfterRemoval = {
      removed: feed.feed_id,
      next: at < 0 ? undefined : (ids[at + 1] ?? ids[at - 1]),
    };
    setFeeds((current) =>
      current?.filter((candidate) => candidate.feed_id !== feed.feed_id),
    );
    offerUndo([feed]);
    // The Feed is gone either way, so a failed refetch still tells the grid
    // (#156).
    void refresh().catch(() => {
      props.onFeedsChanged?.();
      props.onToast("error", "Couldn’t refresh feeds after removing");
    });
  };

  const undoRemove = async (removed: Feed[]) => {
    if (!removed.length) return;
    setUndoFeeds([]);
    window.clearTimeout(undoTimer);
    const results = await Promise.allSettled(
      removed.map(async (feed) => {
        const restored = await props.api.addFeed({
          feed_url: feed.url,
          tags: feed.tags,
          custom_title: feed.custom_title,
          connector: feed.connector,
          title: feed.title,
          site_url: feed.site_url,
          avatar_url:
            feed.connector === "youtube" ? feed.favicon_url : undefined,
        });
        if (
          feed.muted ||
          feed.hide_shorts ||
          feed.always_generate ||
          cadencePin(feed) !== null
        ) {
          await props.api.patchFeed(restored.feed.feed_id, {
            muted: feed.muted,
            hide_shorts:
              feed.connector === "youtube" ? feed.hide_shorts : undefined,
            always_generate: feed.always_generate,
            fetch_interval_h: cadencePin(feed),
          });
        }
      }),
    );
    const failed = results.filter(
      (result) => result.status === "rejected",
    ).length;
    try {
      await refresh();
      props.onToast(
        failed ? "error" : "success",
        failed
          ? `Couldn’t fully restore ${failed} ${failed === 1 ? "feed" : "feeds"}`
          : removed.length === 1
            ? "Feed restored"
            : `${removed.length} feeds restored`,
      );
    } catch {
      props.onToast("error", "Couldn’t refresh feeds after restoring");
    }
  };

  const retryLongBroken = async () => {
    if (triageBusy()) return;
    const targets = [...longBroken()];
    setTriageBusy(true);
    setConfirmRemoval([]);
    props.onToast(
      "success",
      `Retrying ${targets.length} ${targets.length === 1 ? "feed" : "feeds"}`,
    );
    try {
      let rejected = 0;
      // Settle each request before starting the next, continuing after failures.
      for (const feed of targets) {
        const [result] = await Promise.allSettled([
          props.api.retryFeed(feed.feed_id),
        ]);
        if (result.status === "rejected") rejected++;
      }
      // Retry resets errors to queued/ok, so the banner clears before worker results exist.
      await refetch();
      props.onFeedsChanged?.();
      const queued = targets.length - rejected;
      props.onToast(
        rejected ? "error" : "success",
        `Retry queued for ${queued} ${queued === 1 ? "feed" : "feeds"}${rejected ? ` · couldn’t queue ${rejected}` : ""}`,
      );
    } catch {
      props.onToast("error", "Couldn’t refresh feeds after retrying");
    } finally {
      setTriageBusy(false);
    }
  };

  const removeLongBroken = async () => {
    if (triageBusy()) return;
    const targets = [...confirmRemoval()];
    setTriageBusy(true);
    const removed: Feed[] = [];
    try {
      for (const feed of targets) {
        const [result] = await Promise.allSettled([
          props.api.deleteFeed(feed.feed_id),
        ]);
        if (result.status === "fulfilled") removed.push(feed);
      }
      offerUndo(removed);
      const ids = new Set(removed.map((feed) => feed.feed_id));
      setFeeds((current) => current?.filter((feed) => !ids.has(feed.feed_id)));
      if (ids.has(selectedID())) setSelectedID("");
      const failed = targets.length - removed.length;
      if (failed)
        props.onToast(
          "error",
          `Couldn’t remove ${failed} ${failed === 1 ? "feed" : "feeds"}`,
        );
      await refresh();
    } catch {
      props.onToast("error", "Couldn’t refresh feeds after removing");
    } finally {
      setConfirmRemoval([]);
      setTriageBusy(false);
    }
  };

  const recompute = async () => {
    if (recomputing()) return;
    setRecomputing(true);
    try {
      const result = await props.api.recomputeRanking();
      setAccount((current) =>
        current ? { ...current, model: result.model } : current,
      );
      await Promise.all([refetch(), refetchAccount()]);
      props.onToast("success", "Ranking updated");
    } catch {
      props.onToast("error", "Couldn’t recompute");
    } finally {
      setRecomputing(false);
    }
  };

  createEffect(() => {
    const removed = undoFeeds();
    props.onRemovalUndo(
      removed.length
        ? { count: removed.length, undo: () => void undoRemove(removed) }
        : undefined,
    );
  });
  onCleanup(() => {
    window.clearTimeout(undoTimer);
    props.onRemovalUndo(undefined);
  });

  return (
    <main
      ref={view}
      class="feeds-view"
      onKeyDown={(event) => {
        if (
          event.key !== "Escape" ||
          !(event.target instanceof HTMLElement) ||
          !event.target.matches("input, textarea, select")
        )
          return;
        event.preventDefault();
        event.stopPropagation();
        event.target.blur();
      }}
    >
      <header class="feeds-header">
        <AppMark onActivate={props.onBack} />
        {/* A phone's crumb is short enough to keep the header on one line. */}
        <span class="feeds-crumb">
          {phone() ? "/ settings" : "/ feeds & settings"}
        </span>
        <button type="button" class="keys-chip" onClick={props.onKeys}>
          ? keys
        </button>
        <button type="button" class="signout" onClick={props.onSignOut}>
          sign out
        </button>
      </header>

      <section class="feed-manager">
        <div class="feed-manager-title">
          <h1>Feeds</h1>
          {/* The one summary, blank until the Feeds arrive (#164). */}
          <p>
            <Show when={feeds()}>
              {(loaded) => (
                <>
                  {loaded().length === 1
                    ? "1 feed"
                    : `${loaded().length} feeds`}{" "}
                  ·{" "}
                  {/* Only a count above 0 filters: its chip shows only then. */}
                  <Show
                    when={attention() > 0}
                    fallback={<span>0 need attention</span>}
                  >
                    <button
                      type="button"
                      onClick={() => setFilter("attention")}
                    >
                      {attention() === 1
                        ? "1 needs attention"
                        : `${attention()} need attention`}
                    </button>
                  </Show>
                </>
              )}
            </Show>
          </p>
        </div>
        <div class="feed-toolbar">
          <label class="feed-search">
            <Icon name="search" />
            <input
              type="search"
              ref={searchInput}
              value={query()}
              placeholder="Search feeds"
              aria-label="Search feeds"
              onInput={(event) => setQuery(event.currentTarget.value)}
              onKeyDown={(event) => {
                if (event.key !== "Escape") return;
                event.preventDefault();
                event.stopPropagation();
                setQuery("");
                event.currentTarget.blur();
              }}
            />
            <Show when={query() && feeds()}>
              <small>{visibleFeeds().length}</small>
            </Show>
          </label>
          <label class="feed-sort">
            <span class="sr-only">Sort feeds</span>
            <Icon name="sort" class="sort-icon" />
            <select
              value={sort()}
              onChange={(event) =>
                setSort(event.currentTarget.value as FeedSort)
              }
            >
              <option value="title">Title (A–Z)</option>
              <option value="quietest">Quietest this week</option>
              <option value="updated">Last update</option>
              <option value="errors">Errors first</option>
              <option value="extraction">Extraction</option>
            </select>
            <Icon name="chevron-down" class="sort-menu-icon" />
          </label>
          <button
            type="button"
            class="feed-add"
            aria-label="Add feed"
            ref={addButton}
            onClick={() => setAdding(true)}
          >
            <Icon name="add-feed" />
          </button>
        </div>

        <Show when={longBroken().length > 0}>
          <section
            class="feed-triage"
            aria-label="Long-broken feeds"
            aria-busy={triageBusy()}
          >
            <p>
              {longBroken().length}{" "}
              {longBroken().length === 1 ? "feed has" : "feeds have"} been
              failing for over a week.
            </p>
            <div>
              <button
                type="button"
                onClick={() => {
                  setFilter("attention");
                  setSort("errors");
                }}
              >
                Show
              </button>
              <button
                type="button"
                disabled={triageBusy()}
                onClick={retryLongBroken}
              >
                Retry all
              </button>
              <Show
                when={confirmRemoval().length > 0}
                fallback={
                  <button
                    type="button"
                    disabled={triageBusy()}
                    onClick={() => setConfirmRemoval([...longBroken()])}
                  >
                    Remove all
                  </button>
                }
              >
                <span>
                  Remove {confirmRemoval().length}{" "}
                  {confirmRemoval().length === 1 ? "feed" : "feeds"}?
                </span>
                <button
                  type="button"
                  disabled={triageBusy()}
                  onClick={removeLongBroken}
                >
                  Confirm removal
                </button>
                <button
                  type="button"
                  disabled={triageBusy()}
                  onClick={() => setConfirmRemoval([])}
                >
                  Cancel
                </button>
              </Show>
            </div>
          </section>
        </Show>
        <section class="feed-filters" aria-label="Filter feeds">
          <For
            each={
              [
                ["all", "All"],
                ["attention", "Needs attention"],
                ["muted", "Muted"],
                ["never", "Never fetched"],
                ["quiet", "Quiet this week"],
              ] as const
            }
          >
            {([value, label]) => (
              <Show when={value === "all" || counts()[value] > 0}>
                <button
                  type="button"
                  class="tag-chip"
                  aria-pressed={filter() === value}
                  onClick={() => toggleFilter(value)}
                >
                  {label}
                  <Show when={feeds()}>
                    {" "}
                    <span>{counts()[value]}</span>
                  </Show>
                </button>
              </Show>
            )}
          </For>
          <Show when={allTags().length}>
            <section class="feed-filter-tags" aria-label="Tags">
              <For each={allTags()}>
                {(tag) => (
                  <button
                    type="button"
                    class="tag-chip"
                    aria-pressed={filter() === `tag:${tag}`}
                    onClick={() => toggleFilter(`tag:${tag}`)}
                  >
                    {tag} <span>{counts().tags[tag]}</span>
                  </button>
                )}
              </For>
            </section>
          </Show>
        </section>

        <div class="feed-manage-list" ref={list} aria-busy={feeds.loading}>
          <Show
            when={feeds.state !== "pending"}
            fallback={<p class="feed-empty">Loading feeds…</p>}
          >
            <For
              each={visibleIDs()}
              fallback={
                <div class="feed-empty">
                  <p>
                    {filter() !== "all"
                      ? "No feeds match this filter."
                      : query()
                        ? "No feeds match."
                        : "No feeds yet."}
                  </p>
                  <Show
                    when={filter() !== "all"}
                    fallback={
                      <button type="button" onClick={() => setAdding(true)}>
                        <Icon name="add-feed" />
                        {query() ? "Add it as a feed?" : "Add your first feed"}
                      </button>
                    }
                  >
                    <button type="button" onClick={() => setFilter("all")}>
                      Clear filter
                    </button>
                  </Show>
                </div>
              }
            >
              {(id) => (
                <Show when={feedsByID().get(id)}>
                  {(feed) => (
                    <FeedRow feed={feed()} onOpen={() => setSelectedID(id)} />
                  )}
                </Show>
              )}
            </For>
          </Show>
        </div>

        <div class="feed-transfer">
          <div>
            <strong>OPML</strong>
            <span>Move titles, Tags, Mute and Cadence.</span>
          </div>
          {/* Import is the control; the input only opens the chooser. */}
          <input
            ref={input}
            type="file"
            hidden
            accept=".opml,.xml,text/xml,application/xml"
            onChange={(event) => importFile(event.currentTarget.files?.[0])}
          />
          <button type="button" disabled={busy()} onClick={() => input.click()}>
            <Icon name="import-opml" />
            Import
          </button>
          <button type="button" disabled={busy()} onClick={exportOPML}>
            <Icon name="export-opml" />
            Export
          </button>
        </div>
        <Show when={importOutcome()}>
          {(outcome) => <OPMLImportReport outcome={outcome()} />}
        </Show>

        <section class="keyboard-preference" aria-label="Keyboard settings">
          <h2>Keyboard</h2>
          <label class="settings-toggle">
            <span>Letter and symbol shortcuts</span>
            <input
              type="checkbox"
              checked={props.characterShortcuts ?? true}
              onChange={(event) =>
                props.onCharacterShortcuts?.(event.currentTarget.checked)
              }
            />
            <i />
          </label>
          <p>
            Use letters and sequences such as g → t. Turn off for speech input.
            Arrow keys, Tab, Enter and Escape still work.
          </p>
          <button type="button" onClick={props.onKeys}>
            View keyboard shortcuts
          </button>
        </section>

        <DestinationSettings
          api={props.api}
          onSendLabel={(label) => props.onSendLabel?.(label)}
          onToast={props.onToast}
        />

        <details class="feed-operations">
          <summary>Ranking &amp; storage</summary>
          <div>
            <span>
              <Show when={account()?.model}>
                {(model) =>
                  rankingCountsText(
                    model().explicit_count,
                    model().implicit_count,
                  )
                }
              </Show>
            </span>
            <span>
              {props.heartCount} kept · ~{archiveSize(props.heartCount)}
            </span>
            <button
              type="button"
              disabled={recomputing()}
              aria-busy={recomputing()}
              onClick={recompute}
            >
              {recomputing() ? "Recomputing…" : "Recompute ranking"}
            </button>
          </div>
        </details>
      </section>

      <Show when={selectedID()} keyed>
        {(id) => (
          <Show when={selected()}>
            {(feed) => (
              <FeedDrawer
                api={props.api}
                feed={feed()}
                itemCounts={props.itemCounts}
                allTags={allTags()}
                mayAnimate={props.mayAnimate}
                returnFocus={() => drawerReturn(id)}
                onClose={() => {
                  if (selectedID() === id) setSelectedID("");
                }}
                onChanged={refresh}
                onRemove={() => remove(feed())}
                onToast={props.onToast}
              />
            )}
          </Show>
        )}
      </Show>
      <Show when={adding()}>
        <AddFeedDialog
          api={props.api}
          allTags={allTags()}
          mayAnimate={props.mayAnimate}
          returnFocus={() => addButton}
          onClose={() => setAdding(false)}
          onAdded={(feed) => {
            setFeeds((current) => upsertFeed(current, feed));
            props.onFeedsChanged?.();
          }}
          onToast={props.onToast}
        />
      </Show>
    </main>
  );
}

function FeedDrawer(props: {
  api: AppAPI;
  feed: Feed;
  itemCounts: FeedItemCounts | undefined;
  allTags: string[];
  mayAnimate(): boolean;
  /** Where focus goes as it closes: the row that opened it. */
  returnFocus(): HTMLElement | undefined;
  onClose(): void;
  onChanged(): Promise<void>;
  onRemove(): Promise<void>;
  onToast(kind: "success" | "error", message: string): void;
}) {
  const [retrying, setRetrying] = createSignal(false);
  /** Whether Retry in this drawer queued the Feed (#156). */
  const [retried, setRetried] = createSignal(false);
  const [confirming, setConfirming] = createSignal(false);
  const [removing, setRemoving] = createSignal(false);
  let layer!: HTMLDivElement;
  let panel!: HTMLElement;
  let heading!: HTMLHeadingElement;
  let removeFeed: HTMLButtonElement | undefined;
  let confirmRemove: HTMLButtonElement | undefined;
  const overlay = createFeedsOverlay({
    layer: () => layer,
    surface: () => panel,
    mayAnimate: props.mayAnimate,
    // From the right on a desktop; a phone's sheet rises from the bottom.
    entrance: (phone) => [
      { transform: phone ? "translateY(100%)" : "translateX(100%)" },
      { transform: "none" },
    ],
    returnFocus: props.returnFocus,
    onClosed: props.onClose,
  });
  const block = createMemo(() =>
    feedStatusBlock(props.feed, clockNow(), { retried: retried() }),
  );
  // Retry and Remove: in the status block when it offers Retry, else at the
  // end, so muting a Feed scrolled to its end moves nothing under the finger.
  const actionsInBlock = createMemo(
    () => Boolean(block()) && !props.feed.muted,
  );
  /** The action that last held focus, which focus follows when the actions
   * move between the drawer's end and the block (#156). */
  let focusedAction: string | undefined;
  createEffect(
    on(
      actionsInBlock,
      () => {
        if (!focusedAction || panel.contains(document.activeElement)) return;
        panel
          .querySelector<HTMLElement>(`[data-action="${focusedAction}"]`)
          ?.focus();
      },
      { defer: true },
    ),
  );
  const tone = () => feedRowFacts(props.feed, clockNow()).tone;
  const errorDetails = () => feedErrorDetails(props.feed);
  const showConfirm = (shown: boolean) => {
    setConfirming(shown);
    (shown ? confirmRemove : removeFeed)?.focus();
  };

  onMount(() => {
    // The heading, not Name, so a phone raises no keyboard; Tab reaches Name.
    heading.focus();
    const dismiss = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || overlay.leaving()) return;
      // A field's own Escape undoes its typing and leaves it first.
      const active = document.activeElement;
      if (active instanceof HTMLElement && panel.contains(active)) {
        if (active.matches(textFieldSelector)) return;
      }
      event.preventDefault();
      event.stopPropagation();
      if (confirming()) showConfirm(false);
      else overlay.close();
    };
    window.addEventListener("keydown", dismiss, true);
    onCleanup(() => window.removeEventListener("keydown", dismiss, true));
  });

  // Saves run one at a time in the order they were made, so an edit made
  // while another saves waits its turn rather than being dropped (#156).
  let saving: Promise<unknown> = Promise.resolve();
  const patch = (
    value: Partial<
      Pick<
        Feed,
        | "custom_title"
        | "tags"
        | "muted"
        | "hide_shorts"
        | "always_generate"
        | "url"
      >
    > & { fetch_interval_h?: Feed["fetch_interval_h"] | null },
  ) => {
    const save = saving.then(async () => {
      try {
        await props.api.patchFeed(props.feed.feed_id, value);
      } catch {
        props.onToast("error", "Couldn’t update feed");
        return false;
      }
      // The save went through; only the list behind the drawer is stale.
      try {
        await props.onChanged();
      } catch {
        props.onToast("error", "Couldn’t refresh feeds after updating");
      }
      return true;
    });
    saving = save;
    return save;
  };

  // The Tags last asked for, until their save settles: a Tag added while an
  // earlier one still saves builds on it rather than on the stored list.
  const [pendingTags, setPendingTags] = createSignal<string[]>();
  let tagSaves = 0;
  const tags = () => pendingTags() ?? props.feed.tags ?? [];
  const saveTags = (next: string[]) => {
    setPendingTags(next);
    const save = ++tagSaves;
    void patch({ tags: next }).then(() => {
      if (save === tagSaves) setPendingTags(undefined);
    });
  };

  const retry = async () => {
    if (retrying()) return;
    setRetrying(true);
    try {
      await props.api.retryFeed(props.feed.feed_id);
    } catch {
      props.onToast("error", "Couldn’t retry feed");
      setRetrying(false);
      return;
    }
    setRetried(true);
    props.onToast("success", "Feed queued for retry");
    try {
      await props.onChanged();
    } catch {
      props.onToast("error", "Couldn’t refresh feeds after retrying");
    } finally {
      setRetrying(false);
    }
  };

  // A failed removal says so and keeps the confirm; a press while one is in
  // flight does nothing (#156).
  const remove = async () => {
    if (removing()) return;
    setRemoving(true);
    try {
      await props.onRemove();
      overlay.close();
    } catch {
      props.onToast("error", "Couldn’t remove feed");
    } finally {
      setRemoving(false);
    }
  };

  const actions = () => (
    <Show
      when={!confirming()}
      fallback={
        <fieldset class="remove-confirm" aria-labelledby="feed-remove-question">
          <strong id="feed-remove-question">Remove feed?</strong>
          <p>Its live Items vanish now. Kept Items stay in the Archive.</p>
          <div>
            <button
              type="button"
              data-action="cancel-remove"
              onClick={() => showConfirm(false)}
            >
              Cancel
            </button>
            <button
              ref={confirmRemove}
              type="button"
              class="remove"
              data-action="confirm-remove"
              // Busy, not disabled, so focus stays on it while it removes.
              aria-disabled={removing() || undefined}
              aria-busy={removing()}
              onClick={() => void remove()}
            >
              <Icon name="remove-feed" />
              Remove
            </button>
          </div>
        </fieldset>
      }
    >
      <Show when={!props.feed.muted}>
        <button
          type="button"
          class="retry"
          data-action="retry"
          // Busy, not disabled, so focus stays on it while it retries.
          aria-disabled={retrying() || undefined}
          aria-busy={retrying()}
          onClick={retry}
        >
          <Show when={retrying()}>
            <i aria-hidden="true" />
          </Show>
          <Show when={!retrying()}>
            <Icon name="retry" />
          </Show>
          {retrying() ? "Retrying…" : "Retry now"}
        </button>
      </Show>
      <button
        ref={removeFeed}
        type="button"
        class="remove-link"
        data-action="remove"
        onClick={() => showConfirm(true)}
      >
        <Icon name="remove-feed" />
        Remove feed
      </button>
    </Show>
  );

  return (
    <div
      ref={layer}
      class="feed-drawer-layer"
      role="presentation"
      data-leaving={overlay.leaving() ? "" : undefined}
      onPointerDown={overlay.scrim.onPointerDown}
      on:click={overlay.scrim.onClick}
    >
      <aside
        ref={panel}
        class="feed-drawer"
        role="dialog"
        aria-modal="true"
        aria-labelledby="feed-drawer-title"
        onKeyDown={(event) => keepTabInside(panel, event)}
        onFocusIn={(event) => {
          focusedAction =
            event.target instanceof HTMLElement
              ? event.target.closest<HTMLElement>("[data-action]")?.dataset
                  .action
              : undefined;
        }}
      >
        <button
          type="button"
          class="drawer-close"
          aria-label="Close feed details"
          onClick={overlay.close}
        >
          <Icon name="close" />
        </button>
        <header>
          <FeedIcon feed={props.feed} size={32} />
          <div>
            <div>
              <h2 id="feed-drawer-title" ref={heading} tabIndex={-1}>
                {displayTitle(props.feed)}
              </h2>
            </div>
            <code class="feed-source-url">{props.feed.url}</code>
            <small>{drawerDescriptor(props.feed)}</small>
          </div>
        </header>
        {/* A Feed that isn't fetching cleanly leads with what happened, for
            how long and when Sema tries again, Retry and Remove beside it
            (#158). It carries no live region. */}
        <Show when={block()}>
          {(lead) => (
            <section
              class="feed-status-block"
              aria-label="Feed Status"
              data-tone={tone()}
            >
              <p>
                <strong>{lead().lead}</strong>
                {lead().detail}
              </p>
              <Show when={actionsInBlock()}>
                <div class="drawer-actions">{actions()}</div>
              </Show>
            </section>
          )}
        </Show>
        <Show when={errorDetails()}>
          {(raw) => (
            <details class="feed-error-details">
              <summary>Details</summary>
              <code>{raw()}</code>
            </details>
          )}
        </Show>

        <label class="drawer-field">
          <span>NAME</span>
          <input
            value={props.feed.custom_title ?? ""}
            placeholder={props.feed.title || domainName(props.feed.url)}
            onKeyDown={(event) => {
              if (event.key !== "Escape") return;
              // Escape undoes the typing and leaves the field, saving nothing.
              event.preventDefault();
              event.stopPropagation();
              event.currentTarget.value = props.feed.custom_title ?? "";
              heading.focus();
            }}
            onBlur={(event) => {
              const field = event.currentTarget;
              const next = field.value.trim();
              if (next !== (props.feed.custom_title ?? ""))
                void patch({ custom_title: next }).then((saved) => {
                  // A failed save shows the stored Name again, beside its
                  // toast, unless the field was edited since (#164).
                  if (!saved && field.value.trim() === next)
                    field.value = props.feed.custom_title ?? "";
                });
            }}
          />
        </label>
        {/* After Name, so Tab from the heading reaches Name first (#157). */}
        <Show when={props.feed.site_url}>
          {(siteURL) => (
            <a
              class="drawer-site-link"
              href={siteURL()}
              target="_blank"
              rel="noreferrer"
            >
              Visit site
              <Icon name="open-original" />
            </a>
          )}
        </Show>
        <div class="drawer-field">
          <span>TAGS</span>
          <TagEditor
            tags={tags()}
            suggestions={props.allTags}
            onChange={saveTags}
            onEscape={() => heading.focus()}
          />
        </div>

        <fieldset
          class="drawer-field interval-field"
          disabled={props.feed.muted}
        >
          <legend>CADENCE</legend>
          <div>
            <For each={[null, 1, 3, 6, 24] as const}>
              {(interval) => (
                <button
                  type="button"
                  classList={{
                    active: cadencePin(props.feed) === interval,
                  }}
                  aria-pressed={cadencePin(props.feed) === interval}
                  onClick={() => void patch({ fetch_interval_h: interval })}
                >
                  {interval === null ? "Auto" : `${interval}h`}
                </button>
              )}
            </For>
          </div>
          <small>{cadenceLabel(props.feed)}</small>
        </fieldset>
        <section class="drawer-content">
          <h3>CONTENT</h3>
          {/* The unread count and Feed Lean live here, in words, never on the
              row (#158). A count that failed stays unavailable. */}
          <div class="content-row">
            <span>
              <strong>Unread Items</strong>
              <small>Live Items you haven’t read</small>
            </span>
            <span class="drawer-unread">
              {feedCount(props.itemCounts, props.feed.feed_id)?.unread ??
                "unavailable"}
            </span>
          </div>
          <div class="content-row">
            <span>
              <strong>Feed Lean</strong>
              <small>{feedLeanText(props.feed)}</small>
            </span>
          </div>
          <div class="content-row extraction-row">
            <span>
              <strong>Extraction</strong>
              <small>{extractionText(props.feed)} · excludes Link Items</small>
            </span>
            <Show when={extractionShare(props.feed) !== undefined}>
              <i class="extraction-bar" aria-hidden="true">
                <b style={{ width: `${extractionShare(props.feed)}%` }} />
              </i>
            </Show>
          </div>
          <label class="content-row generate-row">
            <span>
              <strong>Always generate summaries</strong>
              <small>
                {props.feed.always_generate
                  ? "On for this feed · adds ~2s to first open"
                  : "Even when the body extracts cleanly"}
              </small>
            </span>
            <input
              type="checkbox"
              checked={props.feed.always_generate}
              onChange={saveSwitch(
                () => props.feed.always_generate,
                (always_generate) => patch({ always_generate }),
              )}
            />
            <i />
          </label>
        </section>
        <MuteControl feed={props.feed} onChange={(muted) => patch({ muted })} />
        <Show when={props.feed.connector === "youtube"}>
          <label class="mute-row shorts-row">
            <Icon name="play" />
            <span>
              <strong>Hide Shorts</strong>
              <small>Skip vertical uploads under 60s</small>
            </span>
            <input
              type="checkbox"
              checked={props.feed.hide_shorts}
              onChange={saveSwitch(
                () => props.feed.hide_shorts,
                (hide_shorts) => patch({ hide_shorts }),
              )}
            />
            <i />
          </label>
        </Show>
        <Show when={!actionsInBlock()}>
          <div class="drawer-actions">{actions()}</div>
        </Show>
      </aside>
    </div>
  );
}

function FeedRow(props: { feed: Feed; onOpen(): void }) {
  const facts = createMemo(() => feedRowFacts(props.feed, clockNow()));
  return (
    <button
      type="button"
      class="feed-manage-row"
      classList={{ muted: props.feed.muted }}
      aria-label={`${displayTitle(props.feed)}, ${facts().spoken}`}
      data-feed-id={props.feed.feed_id}
      onClick={props.onOpen}
    >
      <FeedIcon feed={props.feed} />
      <div class="feed-row-copy">
        <div>
          <strong>{displayTitle(props.feed)}</strong>
          <Show when={props.feed.link_feed}>
            <span class="tag-chip">Link Feed</span>
          </Show>
          <For each={(props.feed.tags ?? []).slice(0, 3)}>
            {(tag) => <span class="tag-chip">{tag}</span>}
          </For>
        </div>
        {/* One line of facts, "domain · cause · age" (#158). */}
        <small class="feed-row-facts">
          <span>{facts().domain}</span>
          <Show when={facts().cause}>
            {(cause) => (
              <>
                {" · "}
                <span class="feed-cause" data-tone={facts().tone}>
                  {cause()}
                </span>
              </>
            )}
          </Show>
          <Show when={facts().age}>{(age) => ` · ${age()}`}</Show>
        </small>
      </div>
    </button>
  );
}

function AddFeedDialog(props: {
  api: AppAPI;
  allTags: string[];
  mayAnimate(): boolean;
  /** Where focus goes as it closes when what opened it has gone. */
  returnFocus(): HTMLElement;
  onClose(): void;
  onAdded(feed: Feed): void;
  onToast(kind: "success" | "error", message: string): void;
}) {
  const [address, setAddress] = createSignal("");
  const [state, setState] = createSignal<DiscoveryState>("idle");
  const [candidates, setCandidates] = createSignal<FeedCandidate[]>([]);
  const [selected, setSelected] = createSignal(0);
  const [tags, setTags] = createSignal<string[]>([]);
  const [error, setError] = createSignal("");
  const [direct, setDirect] = createSignal(false);
  const [adding, setAdding] = createSignal(false);
  const [addError, setAddError] = createSignal("");
  const phone = createMediaQuery(phoneViewportQuery);
  let timer: number | undefined;
  let layer!: HTMLDivElement;
  let dialog!: HTMLElement;
  let input!: HTMLInputElement;
  let errorPanel: HTMLDivElement | undefined;
  // What opened it, unless a click left focus on the page, as Safari's
  // does: the body is no opener, and props.returnFocus stands in (#156).
  const active = document.activeElement;
  const opener =
    active instanceof HTMLElement && active.closest(".feeds-view")
      ? active
      : undefined;
  const overlay = createFeedsOverlay({
    layer: () => layer,
    surface: () => dialog,
    mayAnimate: props.mayAnimate,
    // A phone's sheet rises from the bottom; a desktop's dialog rises a
    // little as it fades in.
    entrance: (phone) =>
      phone
        ? [{ transform: "translateY(100%)" }, { transform: "none" }]
        : [
            { opacity: 0, transform: "translateY(12px)" },
            { opacity: 1, transform: "none" },
          ],
    returnFocus: () => (opener?.isConnected ? opener : props.returnFocus()),
    onClosed: props.onClose,
  });

  onMount(() => input.focus());
  onCleanup(() => window.clearTimeout(timer));

  /** The latest discovery; one that answers after another started, or after
   * the address changed, is dropped (#156). */
  let discovery = 0;
  const resolve = async () => {
    window.clearTimeout(timer);
    const value = address().trim();
    if (!value) return;
    const request = ++discovery;
    setState("loading");
    setError("");
    try {
      const result = await props.api.discoverFeed(value);
      if (request !== discovery) return;
      setCandidates(result);
      setSelected(0);
      setState(discoveredCandidateState(result));
    } catch (caught) {
      if (request !== discovery) return;
      setCandidates([]);
      setError(discoveryFailureMessage(caught));
      setState(discoveredCandidateState([], true));
      queueMicrotask(() =>
        errorPanel?.querySelector<HTMLElement>("a, button")?.focus(),
      );
    }
  };

  // Blur discovers only an address typed since the last discovery.
  const scheduleResolve = () => {
    if (direct() || state() !== "idle" || !address().trim()) return;
    window.clearTimeout(timer);
    timer = window.setTimeout(() => void resolve(), 400);
  };

  const edit = () => {
    setState("idle");
    input.focus();
    input.select();
  };

  const add = async () => {
    const candidate = direct() ? undefined : chosen();
    const feedURL = direct() ? absoluteAddress(address()) : candidate?.feed_url;
    if (!feedURL) return;
    setAddError("");
    setAdding(true);
    try {
      const result = await props.api.addFeed({
        feed_url: feedURL,
        tags: tags(),
        connector: candidate?.connector,
        title: candidate?.title,
        site_url: candidate?.site_url,
        badge_url: candidate?.badge_url,
        avatar_url: candidate?.avatar_url,
      });
      props.onAdded(result.feed);
      props.onToast("success", "Feed added");
      overlay.close();
    } catch (caught) {
      setAddError(addFeedErrorMessage(caught));
    } finally {
      setAdding(false);
    }
  };

  // Only a choice on screen can be added or named on the primary.
  const chosen = createMemo(() =>
    state() === "single" || state() === "multiple"
      ? candidates()[selected()]
      : undefined,
  );

  return (
    <div
      ref={layer}
      class="add-feed-layer"
      role="presentation"
      data-leaving={overlay.leaving() ? "" : undefined}
      onPointerDown={overlay.scrim.onPointerDown}
      on:click={overlay.scrim.onClick}
    >
      <section
        ref={dialog}
        class="add-feed-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="add-feed-title"
        onKeyDown={(event) => {
          if (event.key === "Escape") {
            event.preventDefault();
            event.stopPropagation();
            overlay.close();
          } else keepTabInside(dialog, event);
        }}
      >
        <header>
          <div>
            <h2 id="add-feed-title">Add feed</h2>
            <p>A homepage, a feed URL, or a channel.</p>
          </div>
          <button
            type="button"
            aria-label="Close add feed"
            onClick={overlay.close}
          >
            <Icon name="close" />
          </button>
        </header>
        <label class="add-address">
          <span>ADDRESS</span>
          <div>
            <input
              ref={input}
              value={address()}
              placeholder="example.com"
              onInput={(event) => {
                discovery++;
                setAddress(event.currentTarget.value);
                setState("idle");
                setDirect(false);
                setAddError("");
              }}
              onBlur={scheduleResolve}
              onKeyDown={(event) => {
                if (event.key === "Enter") {
                  event.preventDefault();
                  if (adding()) return;
                  // A typed feed address adds as it is, like the primary.
                  if (
                    direct() ||
                    state() === "single" ||
                    state() === "multiple"
                  )
                    void add();
                  else void resolve();
                }
              }}
            />
            <Show when={state() === "loading"}>
              <i
                class="field-spinner"
                role="status"
                aria-label="Finding feeds"
              />
            </Show>
          </div>
        </label>

        <Show when={state() === "single"}>
          <CandidateCard candidate={candidates()[0]} />
        </Show>
        <Show when={state() === "multiple"}>
          <fieldset class="candidate-list">
            <legend>CHOOSE A FEED</legend>
            <For each={candidates()}>
              {(candidate, index) => (
                <label>
                  <input
                    type="radio"
                    name="candidate"
                    checked={selected() === index()}
                    onChange={() => {
                      setSelected(index());
                      setAddError("");
                    }}
                  />
                  <CandidateCard candidate={candidate} compact />
                </label>
              )}
            </For>
          </fieldset>
        </Show>
        <Show when={state() === "none"}>
          <div class="discovery-note">
            <strong>No feed found</strong>
            <p>Sema checked the page head, /feed, /rss.xml, and /atom.xml.</p>
            <button
              type="button"
              onClick={() => {
                setDirect(true);
                setState("idle");
                input.focus();
              }}
            >
              Enter feed URL directly
            </button>
          </div>
        </Show>
        <Show when={state() === "error"}>
          <div
            ref={errorPanel}
            class="discovery-error"
            role="alert"
            aria-live="polite"
          >
            <p class="form-message error">{error()}</p>
            <code>{address()}</code>
            <div>
              <button type="button" onClick={edit}>
                Edit address
              </button>
            </div>
          </div>
        </Show>

        <div class="add-tags">
          <span>TAGS · OPTIONAL</span>
          <TagEditor
            tags={tags()}
            suggestions={props.allTags}
            onChange={setTags}
          />
        </div>
        <Show when={addError()}>
          <p class="form-message error add-feed-error" role="alert">
            {addError()}
          </p>
        </Show>
        <footer>
          <button type="button" onClick={overlay.close}>
            Cancel
          </button>
          <button
            type="button"
            class="primary"
            disabled={
              adding() ||
              (!direct() && state() !== "single" && state() !== "multiple") ||
              !address().trim()
            }
            onClick={add}
          >
            <Show when={!adding()}>
              <Icon name="add-feed" />
            </Show>
            <span>
              {adding()
                ? "Adding…"
                : chosen() && !phone()
                  ? `Add ${chosen()?.title}`
                  : "Add feed"}
            </span>
          </button>
        </footer>
      </section>
    </div>
  );
}

function CandidateCard(props: { candidate: FeedCandidate; compact?: boolean }) {
  return (
    <div class="candidate-card" classList={{ compact: props.compact }}>
      <SourceBadge
        connector={props.candidate.connector}
        imageURL={props.candidate.badge_url ?? props.candidate.avatar_url}
        title={props.candidate.title}
        size={36}
      />
      <span>
        <strong>{props.candidate.title}</strong>
        <small>{candidateDescriptor(props.candidate)}</small>
      </span>
    </div>
  );
}

function MuteControl(props: {
  feed: Feed;
  onChange(muted: boolean): Promise<boolean>;
}) {
  return (
    <label class="mute-row">
      <Icon name="mute" />
      <span>
        <strong>Mute feed</strong>
        <small>
          Stop fetching. Its live Items leave every view until you unmute it.
        </small>
      </span>
      <input
        type="checkbox"
        checked={props.feed.muted}
        onChange={saveSwitch(() => props.feed.muted, props.onChange)}
      />
      <i />
    </label>
  );
}

function TagEditor(props: {
  tags: string[];
  suggestions: string[];
  onChange(tags: string[]): void;
  /** After Escape clears the draft Tag and leaves the field. */
  onEscape?(): void;
}) {
  const [draft, setDraft] = createSignal("");
  const [open, setOpen] = createSignal(false);
  /** Why the last Tag committed was refused, until the draft changes. */
  const [refusal, setRefusal] = createSignal<string>();
  const refusalID = createUniqueId();
  const matches = createMemo(() => {
    const needle = draft().trim().toLowerCase();
    if (!needle) return [];
    return props.suggestions
      .filter((tag) => !props.tags.includes(tag) && tag.includes(needle))
      .slice(0, 5);
  });
  const commit = (raw = draft()) => {
    const tag = raw.trim().toLowerCase();
    if (!tag || props.tags.includes(tag)) {
      setDraft("");
      setOpen(false);
      return;
    }
    // A Tag the API would refuse keeps its draft and says why (#164).
    const refused = tagRefusal(props.tags, tag);
    setRefusal(refused);
    if (refused) {
      setOpen(false);
      return;
    }
    props.onChange([...props.tags, tag].sort());
    setDraft("");
    setOpen(false);
  };
  const remove = (tags: string[]) => {
    setRefusal(undefined);
    props.onChange(tags);
  };
  return (
    <>
      <div class="tag-editor">
        <For each={props.tags}>
          {(tag) => (
            <span class="tag-chip">
              {/* A long Tag truncates here, so its × stays in reach (#164). */}
              <span title={tag}>{tag}</span>
              <button
                type="button"
                aria-label={`Remove ${tag} tag`}
                onClick={() =>
                  remove(props.tags.filter((item) => item !== tag))
                }
              >
                <Icon name="close" size={14} />
              </button>
            </span>
          )}
        </For>
        <input
          value={draft()}
          placeholder={props.tags.length ? "add" : "add a tag"}
          aria-label="Add tag"
          aria-invalid={refusal() ? true : undefined}
          aria-describedby={refusal() ? refusalID : undefined}
          onFocus={() => setOpen(Boolean(draft()))}
          onInput={(event) => {
            setDraft(event.currentTarget.value);
            setRefusal(undefined);
            setOpen(true);
          }}
          onKeyDown={(event) => {
            if (event.key === "Enter" || event.key === ",") {
              event.preventDefault();
              commit(matches()[0] ?? draft());
            } else if (event.key === "Escape") {
              event.preventDefault();
              event.stopPropagation();
              setDraft("");
              setRefusal(undefined);
              setOpen(false);
              event.currentTarget.blur();
              props.onEscape?.();
            } else if (
              event.key === "Backspace" &&
              !draft() &&
              props.tags.length
            ) {
              remove(props.tags.slice(0, -1));
            }
          }}
        />
        <Show when={open() && draft()}>
          <div class="tag-suggestions">
            <For each={matches()}>
              {(tag) => (
                <button
                  type="button"
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={() => commit(tag)}
                >
                  {tag}
                </button>
              )}
            </For>
            <Show
              when={!props.suggestions.includes(draft().trim().toLowerCase())}
            >
              <button
                type="button"
                class="new"
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => commit()}
              >
                new tag “{draft().trim().toLowerCase()}” <kbd>↵</kbd>
              </button>
            </Show>
          </div>
        </Show>
      </div>
      <Show when={refusal()}>
        {(message) => (
          <p id={refusalID} class="form-message error tag-refusal" role="alert">
            {message()}
          </p>
        )}
      </Show>
    </>
  );
}

function FeedIcon(props: { feed: Feed; size?: BadgeSize }) {
  return (
    <SourceBadge
      connector={props.feed.connector}
      imageURL={props.feed.favicon_url}
      title={displayTitle(props.feed)}
      size={props.size ?? 20}
      class="feed-icon"
    />
  );
}

function candidateDescriptor(candidate: FeedCandidate): string {
  if (candidate.connector === "youtube") return "YouTube · uploads";
  const timing = candidate.cadence
    ? ` · ${candidate.cadence}`
    : ` · ${formatCount(candidate.item_count)} items`;
  const newest = candidate.newest_item_ts
    ? ` · newest ${relativeTimeAgo(candidate.newest_item_ts)}`
    : "";
  return `${candidate.type.toUpperCase()}${timing}${newest}`;
}

function absoluteAddress(raw: string): string {
  const value = raw.trim();
  return value.includes("://") ? value : `https://${value}`;
}

function formatCount(value: number): string {
  return new Intl.NumberFormat().format(value);
}

/** The fields whose own Escape undoes their typing before the drawer's. */
const textFieldSelector =
  "input:not([type='checkbox'], [type='radio']), textarea";

/** Saves a switch's new state; a failed save turns it back to the stored
 * one, beside its toast (#164). */
function saveSwitch(
  stored: () => boolean,
  save: (on: boolean) => Promise<boolean>,
) {
  return (event: Event & { currentTarget: HTMLInputElement }) => {
    const box = event.currentTarget;
    void save(box.checked).then((saved) => {
      if (!saved) box.checked = stored();
    });
  };
}
